import type { ModelCost } from "../../src/types.ts";

// models.dev v2 目录仍采用实验性模式，因此所有输入都经过下方的 normalizeModelsDevModel() 规范化。
// https://github.com/anomalyco/models.dev/blob/dev/packages/core/src/schema-v2.ts
export const MODELS_DEV_URL = "https://models.dev/experimental/v2.0/api.json";

export type ModelsDevReasoningOption =
	| { type: "toggle" }
	| {
			type: "effort";
			values: Array<"none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max" | "default" | null>;
	  }
	| { type: "budget_tokens"; min?: number; max?: number };

type ModelsDevEffort = Extract<ModelsDevReasoningOption, { type: "effort" }>["values"][number];

interface V2CachePrices {
	read?: number;
	write?: number | Record<string, number>;
	explicit?: { read?: number; write?: number | Record<string, number> };
}

interface V2CostOverride {
	when: Record<string, unknown>;
	price?: number;
	cache?: V2CachePrices;
}

interface V2ModalityCost {
	input?: { unit?: string; price: number; cache?: V2CachePrices; overrides?: V2CostOverride[] };
	output?: { unit?: string; price: number; overrides?: V2CostOverride[] };
}

interface V2ApiEntry {
	base_url: string;
	path?: string;
	sdk?: { aisdk?: string };
	compatibility?: Record<string, unknown>;
	capabilities?: Record<string, unknown>;
}

/** 目录需要读取的 models.dev v2 模型字段。 */
export interface ModelsDevV2Model {
	id: string;
	/** 模型原厂的 `<provider>/<id>`，如 `anthropic/claude-sonnet-5-5`。部分原厂条目省略此字段。 */
	canonical_id?: string;
	type: string;
	name: string;
	status?: string;
	modalities: { input: string[]; output: string[] };
	capabilities: {
		tools: { supported: boolean };
		reasoning: {
			supported: boolean;
			toggle?: boolean;
			effort?: ModelsDevEffort[];
			budget?: { min?: number; max?: number };
		};
		structured_output?: boolean;
	};
	limit?: { context?: number; input?: number; output?: number };
	cost?: { text?: V2ModalityCost };
	api: Record<string, V2ApiEntry>;
}

export type ModelsDevV2Catalog = Record<string, { models?: Record<string, ModelsDevV2Model> }>;

/** models.dev 列出的价格，缺失时保留 undefined。 */
export interface ModelsDevCost {
	input?: number;
	output?: number;
	cacheRead?: number;
	cacheWrite?: number;
	/** 按上下文长度划分的价格档，缺少的费率沿用基础价。 */
	tiers?: Array<{ above: number; input?: number; output?: number; cacheRead?: number; cacheWrite?: number }>;
}

/** 提供该模型的一种 API，顺序与 models.dev 一致。 */
export interface ModelsDevApi {
	protocol: string;
	baseUrl: string;
	aisdk?: string;
}

/** 供目录使用的规范化 models.dev 模型。 */
export interface ModelsDevModel {
	id: string;
	/** 模型在 models.dev 原厂条目中的 ID，如 `anthropic/claude-sonnet-5-5`。 */
	canonicalId?: string;
	name: string;
	type: string;
	status?: string;
	toolCall: boolean;
	structuredOutput: boolean;
	reasoning: boolean;
	/** 模型不支持推理时为 undefined。 */
	reasoningOptions?: ModelsDevReasoningOption[];
	imageInput: boolean;
	textInput: boolean;
	textOutput: boolean;
	contextWindow?: number;
	maxTokens?: number;
	cost: ModelsDevCost;
	apis: ModelsDevApi[];
	/** 完整的 v2 条目，供读取上方未规范化的字段。 */
	source: ModelsDevV2Model;
}

function firstPrice(write: number | Record<string, number> | undefined): number | undefined {
	return typeof write === "object" ? Object.values(write)[0] : write;
}

// models.dev 为各缓存有效期分别列出写入价，第一项是服务端默认值。
function cacheWritePrice(cache: V2CachePrices | undefined): number | undefined {
	return firstPrice(cache?.write) ?? firstPrice(cache?.explicit?.write);
}

function contextThreshold(when: Record<string, unknown>): number | undefined {
	const keys = Object.keys(when);
	if (keys.length !== 1 || keys[0] !== "context") return undefined;
	const context = when.context as { gt?: unknown; gte?: unknown };
	const size = context.gt ?? context.gte;
	return typeof size === "number" ? size : undefined;
}

function normalizeCost(cost: ModelsDevV2Model["cost"]): ModelsDevCost {
	const input = cost?.text?.input;
	const output = cost?.text?.output;
	const perToken = (unit: string | undefined) => unit === undefined || unit === "token";
	if (!input || !output || !perToken(input.unit) || !perToken(output.unit)) return {};

	// Pi 只映射按上下文长度调整的价格，尚不支持按地区、服务等级和时段计费。
	const tiers = new Map<number, NonNullable<ModelsDevCost["tiers"]>[number]>();
	const tier = (above: number) => {
		let entry = tiers.get(above);
		if (!entry) {
			entry = { above };
			tiers.set(above, entry);
		}
		return entry;
	};
	for (const override of input.overrides ?? []) {
		const above = contextThreshold(override.when);
		if (above === undefined) continue;
		const entry = tier(above);
		if (override.price !== undefined) entry.input = override.price;
		if (override.cache?.read !== undefined) entry.cacheRead = override.cache.read;
		const cacheWrite = cacheWritePrice(override.cache);
		if (cacheWrite !== undefined) entry.cacheWrite = cacheWrite;
	}
	for (const override of output.overrides ?? []) {
		const above = contextThreshold(override.when);
		if (above === undefined) continue;
		if (override.price !== undefined) tier(above).output = override.price;
	}

	return {
		input: input.price,
		output: output.price,
		cacheRead: input.cache?.read,
		cacheWrite: cacheWritePrice(input.cache),
		...(tiers.size > 0 ? { tiers: [...tiers.values()] } : {}),
	};
}

function reasoningOptions(reasoning: ModelsDevV2Model["capabilities"]["reasoning"]): ModelsDevReasoningOption[] {
	const options: ModelsDevReasoningOption[] = [];
	if (reasoning.toggle) options.push({ type: "toggle" });
	if (reasoning.effort !== undefined) options.push({ type: "effort", values: reasoning.effort });
	if (reasoning.budget !== undefined) options.push({ type: "budget_tokens", ...reasoning.budget });
	return options;
}

export function normalizeModelsDevModel(model: ModelsDevV2Model): ModelsDevModel {
	const input = model.modalities?.input ?? [];
	const reasoning = model.capabilities?.reasoning;
	return {
		id: model.id,
		canonicalId: model.canonical_id,
		name: model.name,
		type: model.type,
		status: model.status,
		toolCall: model.capabilities?.tools?.supported === true,
		structuredOutput: model.capabilities?.structured_output === true,
		reasoning: reasoning?.supported === true,
		reasoningOptions: reasoning?.supported ? reasoningOptions(reasoning) : undefined,
		imageInput: input.some((modality) => modality === "image" || modality.startsWith("image/")),
		textInput: input.includes("text"),
		textOutput: (model.modalities?.output ?? []).includes("text"),
		contextWindow: model.limit?.context,
		maxTokens: model.limit?.output,
		cost: normalizeCost(model.cost),
		apis: Object.entries(model.api ?? {}).map(([protocol, entry]) => ({
			protocol,
			baseUrl: entry.base_url,
			aisdk: entry.sdk?.aisdk,
		})),
		source: model,
	};
}

export function roundCost(value: number): number {
	return Number(value.toFixed(6));
}

/** 将 models.dev 价格转换为 Pi 的费用结构，未列费率按零计费。 */
export function modelsDevCost(cost: ModelsDevCost): ModelCost {
	const base = {
		input: cost.input || 0,
		output: cost.output || 0,
		cacheRead: cost.cacheRead || 0,
		cacheWrite: cost.cacheWrite || 0,
	};
	const tiers = cost.tiers?.map((tier) => ({
		inputTokensAbove: tier.above,
		input: tier.input ?? base.input,
		output: tier.output ?? base.output,
		cacheRead: tier.cacheRead ?? base.cacheRead,
		cacheWrite: tier.cacheWrite ?? base.cacheWrite,
	}));
	return tiers && tiers.length > 0 ? { ...base, tiers } : base;
}

/** models.dev 中某提供商指定类型（`chat`、`decision` 等）的模型。 */
export function modelsDevModelsOfType(
	catalog: ModelsDevV2Catalog,
	provider: string,
	type: "chat" | "decision",
): ModelsDevModel[] {
	return (
		Object.values(catalog[provider]?.models ?? {})
			// models.dev v2 始终标明模型类型，Pi 模型可以省略。
			.filter((model) => model.type === type)
			.map(normalizeModelsDevModel)
	);
}
