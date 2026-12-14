// 未接入遥测时复用同一组空操作对象。业务回调照常执行，返回值和异常仍传给调用方。

import type { SpanOptions, TelemetryPropagation, TelemetrySpan } from "./index.ts";
import type { TelemetryCounter, TelemetryHistogram, TelemetryMetrics, TelemetryUpDownCounter } from "./metrics.ts";

async function startNoopSpan<T>(_options: SpanOptions, callback: (span: TelemetrySpan) => T | Promise<T>): Promise<T> {
	return callback(noopTelemetrySpan);
}

const noopCounter: TelemetryCounter = Object.freeze({ add: () => {} });
const noopUpDownCounter: TelemetryUpDownCounter = Object.freeze({ add: () => {} });
const noopHistogram: TelemetryHistogram = Object.freeze({ record: () => {} });

/** 共享的空操作指标工具，不读取或保留元数据、测量值和上下文。 */
export const NOOP_TELEMETRY_METRICS: TelemetryMetrics = Object.freeze({
	counter: () => noopCounter,
	upDownCounter: () => noopUpDownCounter,
	histogram: () => noopHistogram,
});

/** 共享的空操作传播实现，不读取或保留输入。 */
export const NOOP_TELEMETRY_PROPAGATION: TelemetryPropagation = Object.freeze({
	inject: () => undefined,
	extract: () => NOOP_TELEMETRY_CONTEXT,
});

const noopTelemetrySpan: TelemetrySpan = {
	metrics: NOOP_TELEMETRY_METRICS,
	propagation: NOOP_TELEMETRY_PROPAGATION,
	startSpan: startNoopSpan,
	addLink: () => {},
	addEvent: () => {},
	setAttributes: () => {},
	setStatus: () => {},
};
Object.freeze(noopTelemetrySpan);

/** 应用未提供遥测上下文时使用的共享空操作上下文。 */
export const NOOP_TELEMETRY_CONTEXT: TelemetrySpan = noopTelemetrySpan;
