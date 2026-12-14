// 本文件由 catalog/generate.ts 自动生成。
// 请勿手动编辑，在 packages/ai 下运行 npm run generate-models 更新。

import { ANTHROPIC_MODELS } from "./providers/anthropic.models.ts";
import { DEEPSEEK_MODELS } from "./providers/deepseek.models.ts";
import { OPENAI_MODELS } from "./providers/openai.models.ts";

export const MODELS: {
	readonly "anthropic": typeof ANTHROPIC_MODELS;
	readonly "deepseek": typeof DEEPSEEK_MODELS;
	readonly "openai": typeof OPENAI_MODELS;
} = {
	"anthropic": ANTHROPIC_MODELS,
	"deepseek": DEEPSEEK_MODELS,
	"openai": OPENAI_MODELS,
};
