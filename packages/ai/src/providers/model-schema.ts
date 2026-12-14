// 定义模型能力、价格、缓存和输入限制的配置模式。由模式推导静态类型，保证运行时校验与调用方类型一致。

import {
	type Annotations,
	arr,
	int,
	nul,
	num,
	oneOf,
	opt,
	type Static,
	type StaticObject,
	str,
	union,
} from "@earendil-works/pi-schema";
import { openObject as object } from "./schema-builders.ts";

export const THINKING_LEVELS = ["minimal", "low", "medium", "high", "xhigh", "max"] as const;
export const MODEL_THINKING_LEVELS = ["off", ...THINKING_LEVELS] as const;
export const MODEL_INPUT_MODALITIES = ["text", "image"] as const;
export const CACHE_RETENTIONS = ["none", "short", "long"] as const;
export const MODEL_PROMPT_CACHE_RETENTIONS = ["short", "long"] as const;

export const ThinkingLevelSchema = oneOf(THINKING_LEVELS);
export const ModelThinkingLevelSchema = oneOf(MODEL_THINKING_LEVELS);
export const ModelInputModalitySchema = oneOf(MODEL_INPUT_MODALITIES);
export const CacheRetentionSchema = oneOf(CACHE_RETENTIONS);

const ThinkingLevelMapValueSchema = union([str(), nul()]);
export const ThinkingLevelMapSchema = object(
	{
		off: opt(ThinkingLevelMapValueSchema),
		minimal: opt(ThinkingLevelMapValueSchema),
		low: opt(ThinkingLevelMapValueSchema),
		medium: opt(ThinkingLevelMapValueSchema),
		high: opt(ThinkingLevelMapValueSchema),
		xhigh: opt(ThinkingLevelMapValueSchema),
		max: opt(ThinkingLevelMapValueSchema),
	},
	{
		description:
			"各思考级别对应的提供商参数值。字符串会直接发送给提供商，null 会隐藏该级别。未指定时，off 到 high 使用提供商默认值，xhigh 和 max 仅在映射为字符串时可选。",
	},
);

const PromptCacheLifetimeSchema = num({ exclusiveMinimum: 0 });
export const ModelPromptCacheSchema = object(
	{ short: opt(PromptCacheLifetimeSchema), long: opt(PromptCacheLifetimeSchema) },
	{
		description: "短期和长期提示词缓存的预计有效期，单位为秒。pi 仅预热已知有效期的缓存。",
	},
);

const ModelCostRatesProperties = {
	input: num({ description: "每百万个输入 token 的费用（美元）。" }),
	output: num({ description: "每百万个输出 token 的费用（美元）。" }),
	cacheRead: num({ description: "每百万个缓存读取 token 的费用（美元）。" }),
	cacheWrite: num({ description: "每百万个缓存写入 token 的费用（美元）。" }),
};

export const ModelCostRatesSchema = object(ModelCostRatesProperties);
export const ModelCostTierSchema = object({
	inputTokensAbove: num({
		description: "请求的输入 token 总数超过此阈值时使用该档价格。",
	}),
	...ModelCostRatesProperties,
});
export const ModelCostSchema = object({
	...ModelCostRatesProperties,
	tiers: opt(
		arr(ModelCostTierSchema, {
			description: "整个请求的计价档位。取满足条件的最高输入阈值，其对应的价格适用于整个请求。",
		}),
	),
});

const ModelImageResizeProperties = {
	maxWidth: opt(int({ minimum: 1 })),
	maxHeight: opt(int({ minimum: 1 })),
	maxBytes: opt(int({ minimum: 1, description: "Base64 编码后允许的最大字节数。" })),
	jpegQuality: opt(int({ minimum: 1, maximum: 100 })),
};

function modelImageResizeOptions(options?: Annotations<StaticObject<typeof ModelImageResizeProperties>>) {
	return object(ModelImageResizeProperties, options);
}

export const ModelImageResizeOptionsSchema = modelImageResizeOptions();

export const ModelImageInputLimitsSchema = object({
	resize: opt(
		modelImageResizeOptions({
			description: "新图片写入对话历史前使用的缩放配置，避免后续缩放影响缓存。",
		}),
	),
	maxPerMessage: opt(int({ minimum: 1, description: "提供商允许单条消息包含的最大图片数。" })),
	maxPerRequest: opt(int({ minimum: 1, description: "提供商允许单次请求包含的最大图片总数。" })),
});

export const ModelInputLimitsSchema = object({
	maxRequestBytes: opt(int({ minimum: 1, description: "提供商允许的请求序列化后的最大字节数。" })),
	images: opt(ModelImageInputLimitsSchema),
});

export type ThinkingLevel = Static<typeof ThinkingLevelSchema>;
export type ModelThinkingLevel = Static<typeof ModelThinkingLevelSchema>;
export type ThinkingLevelMap = Static<typeof ThinkingLevelMapSchema>;
export type ModelInputModality = Static<typeof ModelInputModalitySchema>;
export type CacheRetention = Static<typeof CacheRetentionSchema>;
export type ModelPromptCache = Static<typeof ModelPromptCacheSchema>;
export type ModelCostRates = Static<typeof ModelCostRatesSchema>;
export type ModelCostTier = Static<typeof ModelCostTierSchema>;
export type ModelCost = Static<typeof ModelCostSchema>;
export type ModelImageResizeOptions = Static<typeof ModelImageResizeOptionsSchema>;
export type ModelImageInputLimits = Static<typeof ModelImageInputLimitsSchema>;
export type ModelInputLimits = Static<typeof ModelInputLimitsSchema>;
