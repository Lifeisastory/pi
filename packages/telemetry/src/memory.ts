// 内存遥测适配器。每个实例隔离记录状态，通过可序列化的载体关联不同记录器中的追踪片段。

import type {
	MetricQuery,
	SpanAttributes,
	SpanLink,
	SpanOptions,
	SpanStatus,
	StoredMetric,
	StoredSpan,
	StoredTrace,
	TelemetryCarrier,
	TelemetryContext,
	TelemetryPropagation,
	TelemetrySpan,
	TelemetryStore,
	TraceQuery,
} from "./index.ts";
import type {
	HistogramOptions,
	InstrumentOptions,
	TelemetryCounter,
	TelemetryHistogram,
	TelemetryMetrics,
	TelemetryUpDownCounter,
} from "./metrics.ts";
import { NOOP_TELEMETRY_CONTEXT } from "./noop.ts";

export interface RecordedTelemetryEvent {
	readonly name: string;
	readonly attributes: Readonly<SpanAttributes>;
}

export interface RecordedTelemetryLink {
	readonly context: Readonly<TelemetryCarrier>;
	readonly attributes: Readonly<SpanAttributes>;
}

export interface RecordedTelemetrySpan {
	readonly id: number;
	/** 本地父片段的 ID。对于根片段或由其他记录器管理父片段的情况，取 null。 */
	readonly parentId: number | null;
	readonly context: Readonly<TelemetryCarrier>;
	readonly parentContext: Readonly<TelemetryCarrier> | null;
	readonly links: readonly RecordedTelemetryLink[];
	readonly name: string;
	readonly attributes: Readonly<SpanAttributes>;
	readonly events: readonly RecordedTelemetryEvent[];
	readonly status: SpanStatus;
	readonly settled: boolean;
	readonly endSequence?: number;
}

export interface RecordedTelemetryMeasurement {
	readonly kind: "counter" | "upDownCounter" | "histogram";
	readonly name: string;
	readonly description?: string;
	readonly unit?: string;
	readonly boundaries?: readonly number[];
	readonly value: number;
	readonly attributes: Readonly<SpanAttributes>;
	readonly context: Readonly<TelemetryCarrier> | null;
}

interface MutableRecordedTelemetryEvent {
	timeMs: number;
	name: string;
	attributes: SpanAttributes;
}

interface MutableRecordedTelemetrySpan {
	startedMs: number;
	clock: number;
	endedMs?: number;
	id: number;
	parentId: number | null;
	context: TelemetryCarrier;
	parentContext: TelemetryCarrier | null;
	links: RecordedTelemetryLink[];
	name: string;
	attributes: SpanAttributes;
	events: MutableRecordedTelemetryEvent[];
	status: SpanStatus;
	explicitStatus: boolean;
	settled: boolean;
	endSequence?: number;
}

interface InMemoryParent {
	context: TelemetryCarrier;
	localId: number | null;
	span?: MutableRecordedTelemetrySpan;
}

function carrierId(carrier: Readonly<TelemetryCarrier>): string {
	return `${carrier["pi-memory-scope"]}:${carrier["pi-memory-span"]}`;
}

// 追踪片段的时间取自校准到系统时间的高精度单调时钟。telemetryNow 和 Chord 的 SQLite
// 存储均以毫秒表示系统时间，精确到微秒。

/**
 * 允许校准时钟与 `Date.now()` 偏离的上限，超过后重新校准。阈值大于 `Date.now()`
 * 截断至整毫秒造成的误差，又足以捕捉值得跟随的跳变，例如手动调整系统时间或单调时钟未计入的睡眠时间。
 */
const TOLERANCE_MS = 10;

/**
 * `performance.now()` 的零点对应的系统时间。首次跟随时钟跳变前使用
 * `performance.timeOrigin`。
 */
let anchor = performance.timeOrigin;

/**
 * 返回自 Unix 纪元起的毫秒数，四舍五入到微秒。用单调且具有亚毫秒精度的 `performance.now()`
 * 加上与系统时间的偏移。两者偏差在 10 毫秒以内时，进程内各时间点的顺序和间隔精确到微秒。超出后重新以整毫秒精度对齐
 * `Date.now()`。本包的适配器和 Chord 的 SQLite 存储均通过此函数记录片段开始时间，以保持一致。
 */
export function telemetryNow(): number {
	const clock = performance.now();
	const wall = Date.now();
	if (Math.abs(anchor + clock - wall) > TOLERANCE_MS) anchor = wall - clock;
	return microseconds(anchor + clock);
}

/** 将 `ms` 四舍五入到微秒，与片段时间精度一致。 */
function microseconds(ms: number): number {
	return Math.round(ms * 1000) / 1000;
}

// 片段结束后仍保留身份信息，同时避免在通用上下文接口中暴露后端 ID。
const contextCarriers = new WeakMap<TelemetryContext, TelemetryCarrier>();

interface InMemoryTelemetryState {
	metrics: TelemetryMetrics;
	propagation: TelemetryPropagation;
	scope: string;
	spans: MutableRecordedTelemetrySpan[];
	measurements: { intervalMs: number; measurement: RecordedTelemetryMeasurement }[];
	nextSpanId: number;
	nextEndSequence: number;
}

function copyAttributes(attributes?: SpanAttributes): SpanAttributes {
	return Object.fromEntries(
		Object.entries(attributes ?? {})
			.filter(([, value]) => value !== undefined)
			.map(([name, value]) => [name, Array.isArray(value) ? [...value] : value]),
	);
}

function copyLink(link: SpanLink): RecordedTelemetryLink | undefined {
	const context = contextCarriers.get(link.context);
	return context ? { context: { ...context }, attributes: copyAttributes(link.attributes) } : undefined;
}

function copyStatus(status: SpanStatus): SpanStatus {
	if (status.status === "ok") return { status: "ok" };
	return status.error
		? { status: "error", error: { name: status.error.name, message: status.error.message } }
		: { status: "error" };
}

function createSpan(
	state: InMemoryTelemetryState,
	parent: InMemoryParent | undefined,
	options: SpanOptions,
): MutableRecordedTelemetrySpan {
	const name = options.name;
	const attributes = copyAttributes(options.attributes);
	const links: RecordedTelemetryLink[] = [];
	for (const link of options.links ?? []) {
		const copy = copyLink(link);
		if (copy) links.push(copy);
	}
	const id = state.nextSpanId++;
	return {
		startedMs: telemetryNow(),
		clock: performance.now(),
		id,
		parentId: parent?.localId ?? null,
		context: {
			"pi-memory-scope": state.scope,
			"pi-memory-span": String(id),
			"pi-memory-trace": parent?.context["pi-memory-trace"] ?? `${state.scope}:${id}`,
		},
		parentContext: parent ? { ...parent.context } : null,
		links,
		name,
		attributes,
		events: [],
		status: { status: "ok" },
		explicitStatus: false,
		settled: false,
	};
}

/** 父片段结束后仍执行回调，保留指标与传播能力，但不再记录新的子片段。 */
function startInertSpan<T>(
	state: InMemoryTelemetryState,
	options: SpanOptions,
	callback: (span: TelemetrySpan) => T | Promise<T>,
): Promise<T> {
	return NOOP_TELEMETRY_CONTEXT.startSpan(options, (noop) =>
		callback({
			...noop,
			metrics: state.metrics,
			propagation: state.propagation,
			startSpan: <Result>(
				childOptions: SpanOptions,
				childCallback: (span: TelemetrySpan) => Result | Promise<Result>,
			) => startInertSpan(state, childOptions, childCallback),
		}),
	);
}

/** 以回调为片段的生命周期。异常只在没有显式状态时标记失败，结束顺序在 finally 中统一记录。 */
async function startInMemorySpan<T>(
	state: InMemoryTelemetryState,
	parent: InMemoryParent | undefined,
	options: SpanOptions,
	callback: (span: TelemetrySpan) => T | Promise<T>,
): Promise<T> {
	if (parent?.span?.settled) return startInertSpan(state, options, callback);

	const recordedSpan = createSpan(state, parent, options);
	state.spans.push(recordedSpan);

	const span: TelemetrySpan = {
		metrics: state.metrics,
		propagation: state.propagation,
		startSpan: <Result>(
			childOptions: SpanOptions,
			childCallback: (child: TelemetrySpan) => Result | Promise<Result>,
		) =>
			startInMemorySpan(
				state,
				{ context: recordedSpan.context, localId: recordedSpan.id, span: recordedSpan },
				childOptions,
				childCallback,
			),
		addLink(link) {
			if (recordedSpan.settled) return;
			const copy = copyLink(link);
			if (copy) recordedSpan.links.push(copy);
		},
		addEvent(name, attributes) {
			if (recordedSpan.settled) return;
			recordedSpan.events.push({
				name,
				timeMs: microseconds(performance.now() - recordedSpan.clock),
				attributes: copyAttributes(attributes),
			});
		},
		setAttributes(attributes) {
			if (recordedSpan.settled) return;
			recordedSpan.attributes = { ...recordedSpan.attributes, ...copyAttributes(attributes) };
		},
		setStatus(status) {
			if (recordedSpan.settled) return;
			recordedSpan.status = copyStatus(status);
			recordedSpan.explicitStatus = true;
		},
	};

	contextCarriers.set(span, recordedSpan.context);

	try {
		return await callback(span);
	} catch (error) {
		if (!recordedSpan.explicitStatus)
			recordedSpan.status =
				error instanceof Error
					? { status: "error", error: { name: error.name, message: error.message } }
					: { status: "error" };
		throw error;
	} finally {
		recordedSpan.settled = true;
		recordedSpan.endedMs = microseconds(recordedSpan.startedMs + performance.now() - recordedSpan.clock);
		recordedSpan.endSequence = state.nextEndSequence++;
	}
}

/** 创建时复制指标元数据，记录时快照属性与可选的上下文，将每次测量归入对应的十秒区间。 */
function createMeasurementRecorder(
	state: InMemoryTelemetryState,
	kind: RecordedTelemetryMeasurement["kind"],
	name: string,
	options?: HistogramOptions,
): (value: number, attributes?: SpanAttributes, context?: TelemetryContext) => void {
	const description = options?.description;
	const unit = options?.unit;
	const boundaries = kind === "histogram" && options?.boundaries !== undefined ? [...options.boundaries] : undefined;
	const metadata = {
		kind,
		name,
		...(description === undefined ? {} : { description }),
		...(unit === undefined ? {} : { unit }),
		...(boundaries === undefined ? {} : { boundaries }),
	};
	return (value, attributes, context) => {
		const carrier = context === undefined ? undefined : contextCarriers.get(context);
		state.measurements.push({
			intervalMs: Math.floor(Date.now() / 10_000) * 10_000,
			measurement: {
				...metadata,
				value,
				attributes: copyAttributes(attributes),
				context: carrier ? { ...carrier } : null,
			},
		});
	};
}

/**
 * 不依赖特定后端的参考实现，在进程内存中记录追踪片段。为各项测试或独立记录范围创建新实例即可隔离数据。
 */
export class InMemoryTelemetryContext
	implements TelemetryContext, TelemetryPropagation, TelemetryMetrics, TelemetryStore
{
	readonly metrics: TelemetryMetrics = this;
	readonly propagation: TelemetryPropagation = this;
	private readonly state: InMemoryTelemetryState = {
		metrics: this,
		propagation: this,
		scope: crypto.randomUUID(),
		spans: [],
		measurements: [],
		nextSpanId: 1,
		nextEndSequence: 1,
	};

	startSpan<T>(options: SpanOptions, callback: (span: TelemetrySpan) => T | Promise<T>): Promise<T> {
		return startInMemorySpan(this.state, undefined, options, callback);
	}

	/** 为已知片段或提取的父上下文返回一份独立的载体副本，已结束的片段也适用。 */
	inject(context: TelemetryContext): TelemetryCarrier | undefined {
		const carrier = contextCarriers.get(context);
		return carrier ? { ...carrier } : undefined;
	}

	/** 载体标识符缺失或类型不是字符串时，回退到当前记录器的根上下文。 */
	extract(carrier: TelemetryCarrier | undefined): TelemetryContext {
		const scope = carrier?.["pi-memory-scope"];
		const span = carrier?.["pi-memory-span"];
		const traceId = carrier?.["pi-memory-trace"];
		if (typeof scope !== "string" || typeof span !== "string" || typeof traceId !== "string") return this;
		const context = { "pi-memory-scope": scope, "pi-memory-span": span, "pi-memory-trace": traceId };
		const localId = scope === this.state.scope ? Number(span) : null;
		const parent: TelemetryContext = {
			metrics: this,
			propagation: this,
			startSpan: <T>(options: SpanOptions, callback: (span: TelemetrySpan) => T | Promise<T>) =>
				startInMemorySpan(this.state, { context, localId }, options, callback),
		};
		contextCarriers.set(parent, context);
		return parent;
	}

	counter(name: string, options?: InstrumentOptions): TelemetryCounter {
		return { add: createMeasurementRecorder(this.state, "counter", name, options) };
	}

	upDownCounter(name: string, options?: InstrumentOptions): TelemetryUpDownCounter {
		return { add: createMeasurementRecorder(this.state, "upDownCounter", name, options) };
	}

	histogram(name: string, options?: HistogramOptions): TelemetryHistogram {
		return { record: createMeasurementRecorder(this.state, "histogram", name, options) };
	}

	/** 存储查询只返回已结束的片段。先按开始时间排序，再以 ID 消除同一时间戳的歧义。 */
	private storedSpans(): StoredSpan[] {
		return this.state.spans
			.filter((span) => span.settled)
			.map((span) => ({
				id: carrierId(span.context),
				traceId: span.context["pi-memory-trace"]!,
				...(span.parentContext ? { parentId: carrierId(span.parentContext) } : {}),
				name: span.name,
				startedMs: span.startedMs,
				endedMs: span.endedMs!,
				attributes: copyAttributes(span.attributes),
				events: span.events.map((event) => ({
					name: event.name,
					timeMs: event.timeMs,
					attributes: copyAttributes(event.attributes),
				})),
				links: span.links.map((link) => ({
					traceId: link.context["pi-memory-trace"]!,
					spanId: carrierId(link.context),
					attributes: copyAttributes(link.attributes),
				})),
				status: copyStatus(span.status),
			}))
			.sort((a, b) => a.startedMs - b.startedMs || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
	}

	async getTrace(traceId: string): Promise<StoredTrace | undefined> {
		const spans = this.storedSpans().filter((span) => span.traceId === traceId);
		return spans.length ? { traceId, spans } : undefined;
	}

	/** 按调用链分组后筛选。游标同时保存首个片段的开始时间和调用链 ID，避免同一时间开始的调用链在翻页时遗漏。 */
	async findTraces(query: TraceQuery = {}): Promise<{ traces: readonly StoredTrace[]; cursor?: string }> {
		const limit = query.limit ?? 20;
		const after = query.cursor === undefined ? undefined : (JSON.parse(query.cursor) as [number, string]);
		const grouped = new Map<string, { traceId: string; spans: StoredSpan[] }>();
		for (const span of this.storedSpans()) {
			let trace = grouped.get(span.traceId);
			if (!trace) {
				trace = { traceId: span.traceId, spans: [] };
				grouped.set(span.traceId, trace);
			}
			trace.spans.push(span);
		}
		const matches = [...grouped.values()]
			.filter((trace) => {
				const first = trace.spans[0]!;
				return (
					(query.name === undefined || first.name === query.name) &&
					(query.startMin === undefined || first.startedMs >= query.startMin) &&
					(query.startMax === undefined || first.startedMs <= query.startMax) &&
					(!after || first.startedMs < after[0] || (first.startedMs === after[0] && trace.traceId > after[1])) &&
					(!query.errors || trace.spans.some((span) => span.status.status === "error")) &&
					(!query.attributes ||
						trace.spans.some((span) =>
							Object.entries(query.attributes!).every(([key, value]) => span.attributes[key] === value),
						))
				);
			})
			.sort(
				(a, b) =>
					b.spans[0]!.startedMs - a.spans[0]!.startedMs ||
					(a.traceId < b.traceId ? -1 : a.traceId > b.traceId ? 1 : 0),
			);
		const traces = matches.slice(0, limit);
		const last = traces.at(-1)!;
		return {
			traces,
			...(matches.length > limit ? { cursor: JSON.stringify([last.spans[0]!.startedMs, last.traceId]) } : {}),
		};
	}

	/** 将原始测量值逐条读取为计数为 1 的记录，不影响 getMetrics() 的快照。 */
	async findMetrics(query: MetricQuery): Promise<readonly StoredMetric[]> {
		return this.state.measurements
			.filter(
				({ intervalMs, measurement }) =>
					measurement.name === query.name &&
					(query.startMin === undefined || intervalMs >= query.startMin) &&
					(query.startMax === undefined || intervalMs <= query.startMax) &&
					Object.entries(query.attributes ?? {}).every(([key, value]) => measurement.attributes[key] === value),
			)
			.map(({ intervalMs, measurement }) => ({
				intervalMs,
				name: measurement.name,
				kind: measurement.kind,
				...(measurement.unit === undefined ? {} : { unit: measurement.unit }),
				attributes: copyAttributes(measurement.attributes),
				count: 1,
				sum: measurement.value,
				min: measurement.value,
				max: measurement.value,
			}));
	}

	/** 按记录顺序返回独立的原始测量值副本，不聚合。 */
	getMetrics(): readonly RecordedTelemetryMeasurement[] {
		return this.state.measurements.map(({ measurement }) => ({
			...measurement,
			...(measurement.boundaries === undefined ? {} : { boundaries: [...measurement.boundaries] }),
			attributes: copyAttributes(measurement.attributes),
			context: measurement.context ? { ...measurement.context } : null,
		}));
	}

	/** 按片段开始顺序返回独立快照。 */
	getSpans(): readonly RecordedTelemetrySpan[] {
		return this.state.spans.map((span) => ({
			id: span.id,
			parentId: span.parentId,
			context: { ...span.context },
			parentContext: span.parentContext ? { ...span.parentContext } : null,
			links: span.links.map((link) => ({
				context: { ...link.context },
				attributes: copyAttributes(link.attributes),
			})),
			name: span.name,
			attributes: copyAttributes(span.attributes),
			events: span.events.map((event) => ({
				name: event.name,
				attributes: copyAttributes(event.attributes),
			})),
			status: copyStatus(span.status),
			settled: span.settled,
			...(span.endSequence === undefined ? {} : { endSequence: span.endSequence }),
		}));
	}
}
