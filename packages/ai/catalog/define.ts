import type { Api, KnownApi, Model, ModelInputLimits, ThinkingLevelMap } from "../src/types.ts";
import type { CatalogSources } from "./sources/index.ts";
import { type ModelsDevModel, modelsDevCost, modelsDevModelsOfType } from "./sources/models-dev.ts";

export type ChatModel = Model<Api>;
export type ModelCompat<TApi extends Api> = NonNullable<Model<TApi>["compat"]>;

/** 各 API 的默认兼容配置。模型自身的 compat 优先；也可传入函数，根据模型选择默认值。 */
export type ApiCompatDefaults = {
	[TApi in KnownApi]?: ModelCompat<TApi> | ((model: Model<TApi>) => ModelCompat<TApi>);
};

/** 传给每个提供商钩子的参数。 */
export interface ProviderContext {
	/** 正在构建目录的提供商。 */
	readonly providerId: string;
	readonly sources: CatalogSources;
	/** 上游数据异常时直接报错，不降级处理。 */
	readonly strict: boolean;
	/** 另一提供商的对话模型副本，尚未应用共享规则。 */
	providerModels(providerId: string): ChatModel[];
	/** 构建模型时记录的 models.dev 原始条目，可能不存在。 */
	modelsDevSource(model: ChatModel): ModelsDevModel | undefined;
	/** 保存 models.dev 条目，供共享规则读取推理元数据。 */
	recordModelsDevSource(model: ChatModel, source: ModelsDevModel): void;
}

/**
 * 内置提供商的模型目录。按以下顺序构建。
 * 1. `models()` 合并上游模型和手动定义的模型，并修正数据。
 * 2. 应用 `compat` 默认值和 `families/` 下的模型系列共享规则。
 * 3. `finalize()` 应用提供商特有的规则，覆盖共享设定。
 * 4. 统一规范图片输入限制，再调用 `finalizeAll()`。
 */
export interface ProviderDefinition {
	id: string;
	models?(ctx: ProviderContext): ChatModel[];
	compat?: ApiCompatDefaults;
	finalize?(model: ChatModel, ctx: ProviderContext): void;
	finalizeAll?(models: ChatModel[], ctx: ProviderContext): void;
}

export function defineProvider(definition: ProviderDefinition): ProviderDefinition {
	return definition;
}

/** 将兼容选项浅合并到模型中。 */
export function mergeCompat<TApi extends Api>(model: Model<TApi>, compat: ModelCompat<TApi>): void {
	model.compat = { ...model.compat, ...compat } as ModelCompat<TApi>;
}

/** 浅合并思考级别映射，后写入的值优先。 */
export function mergeThinking(model: ChatModel, map: ThinkingLevelMap): void {
	model.thinkingLevelMap = { ...model.thinkingLevelMap, ...map };
}

/** 支持图片的模型使用提供商的输入限制，模型已有的限制优先。 */
export function withInputLimits(model: ChatModel, limits: ModelInputLimits): void {
	if (!model.input.includes("image")) return;
	model.inputLimits = {
		...limits,
		...model.inputLimits,
		images: { ...limits.images, ...model.inputLimits?.images },
	};
}

/** 只补充上游尚未列出的模型。 */
export function addMissing(models: ChatModel[], additions: readonly ChatModel[]): ChatModel[] {
	for (const addition of additions) {
		if (!models.some((model) => model.id === addition.id)) models.push(addition);
	}
	return models;
}

export interface ModelsDevOptions<TApi extends Api> {
	api: TApi;
	baseUrl: string;
	compat?: ModelCompat<TApi>;
	headers?: Record<string, string>;
	/** 仅选择 models.dev 列在此 API 协议下的模型，如 responses。 */
	protocol?: string;
	/** 跳过 models.dev 标为已弃用的模型。 */
	skipDeprecated?: boolean;
	/** 通过共享规则提供 models.dev 的推理强度，默认为 true。 */
	recordReasoning?: boolean;
	/** models.dev 缺少限制时使用的默认值，各为 4096。 */
	defaultContextWindow?: number;
	defaultMaxTokens?: number;
	/** 额外过滤条件。始终跳过不支持工具调用的模型。 */
	include?(source: ModelsDevModel): boolean;
	/** 调整或替换映射后的模型，返回 undefined 表示跳过。 */
	map?(model: Model<TApi>, source: ModelsDevModel): ChatModel | undefined;
}

/** 将 models.dev 中某个提供商支持工具调用的对话模型映射为 Pi 模型。 */
export function modelsDevModels<TApi extends Api>(
	ctx: ProviderContext,
	sourceProvider: string,
	options: ModelsDevOptions<TApi>,
): ChatModel[] {
	const models: ChatModel[] = [];
	for (const source of modelsDevModelsOfType(ctx.sources.modelsDev, sourceProvider, "chat")) {
		if (!source.toolCall) continue;
		if (options.protocol && !source.apis.some((api) => api.protocol === options.protocol)) continue;
		if (options.skipDeprecated && source.status === "deprecated") continue;
		if (options.include && !options.include(source)) continue;
		const base: Model<TApi> = {
			id: source.id,
			name: source.name || source.id,
			api: options.api,
			provider: ctx.providerId,
			baseUrl: options.baseUrl,
			reasoning: source.reasoning,
			input: source.imageInput ? ["text", "image"] : ["text"],
			cost: modelsDevCost(source.cost),
			contextWindow: source.contextWindow || options.defaultContextWindow || 4096,
			maxTokens: source.maxTokens || options.defaultMaxTokens || 4096,
			...(options.headers ? { headers: { ...options.headers } } : {}),
			...(options.compat ? { compat: { ...options.compat } } : {}),
		};
		const model = options.map ? options.map(base, source) : base;
		if (!model) continue;
		if (options.recordReasoning !== false) ctx.recordModelsDevSource(model, source);
		models.push(model);
	}
	return models;
}
