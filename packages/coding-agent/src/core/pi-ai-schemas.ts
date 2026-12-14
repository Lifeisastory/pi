/**
 * 将 pi-ai 用 pi-schema 定义的配置模式作为 TypeBox 模式提供给代码智能体的
 * models.json 和 settings.json。保持 JSON 不变，只调整类型以适配 TypeBox 的 `Static`。
 */

import {
	type ProviderCompat,
	ProviderCompatSchema as ProviderCompatJsonSchema,
} from "@earendil-works/pi-ai/providers/compat-schema";
import {
	type ModelCost,
	ModelCostSchema as ModelCostJsonSchema,
	type ModelInputLimits,
	ModelInputLimitsSchema as ModelInputLimitsJsonSchema,
	type ModelInputModality,
	ModelInputModalitySchema as ModelInputModalityJsonSchema,
	type ModelPromptCache,
	ModelPromptCacheSchema as ModelPromptCacheJsonSchema,
	type ModelThinkingLevel,
	ModelThinkingLevelSchema as ModelThinkingLevelJsonSchema,
	type ThinkingLevelMap,
	ThinkingLevelMapSchema as ThinkingLevelMapJsonSchema,
} from "@earendil-works/pi-ai/providers/model-schema";
import { Type } from "typebox";

export const ProviderCompatSchema = Type.Unsafe<ProviderCompat>(ProviderCompatJsonSchema);
export const ModelCostSchema = Type.Unsafe<ModelCost>(ModelCostJsonSchema);
export const ModelInputLimitsSchema = Type.Unsafe<ModelInputLimits>(ModelInputLimitsJsonSchema);
export const ModelInputModalitySchema = Type.Unsafe<ModelInputModality>(ModelInputModalityJsonSchema);
export const ModelPromptCacheSchema = Type.Unsafe<ModelPromptCache>(ModelPromptCacheJsonSchema);
export const ModelThinkingLevelSchema = Type.Unsafe<ModelThinkingLevel>(ModelThinkingLevelJsonSchema);
export const ThinkingLevelMapSchema = Type.Unsafe<ThinkingLevelMap>(ThinkingLevelMapJsonSchema);

/** 将 `ModelCostSchema` 的所有字段改为可选，以便只覆盖部分费率。 */
export const PartialModelCostSchema = Type.Unsafe<Partial<ModelCost>>(withoutRequired(ModelCostJsonSchema));

function withoutRequired(schema: object): object {
	const { required: _required, ...rest } = schema as { required?: unknown };
	return rest;
}
