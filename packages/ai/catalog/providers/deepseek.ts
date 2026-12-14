import type { Model } from "../../src/types.ts";
import { defineProvider, mergeCompat } from "../define.ts";
import {
	DEEPSEEK_COMPAT,
	DEEPSEEK_V4_FLASH_THINKING_LEVEL_MAP,
	DEEPSEEK_V4_THINKING_LEVEL_MAP,
} from "../families/deepseek.ts";

// models.dev 上的 DeepSeek 条目滞后于 API。价格见官方文档，当前费用结构尚无法表达分时优惠。
// https://api-docs.deepseek.com/quick_start/pricing
const MODELS: Model<"openai-completions">[] = [
	{
		id: "deepseek-flash",
		name: "DeepSeek V4.1 Flash",
		api: "openai-completions",
		baseUrl: "https://api.deepseek.com",
		provider: "deepseek",
		reasoning: true,
		thinkingLevelMap: DEEPSEEK_V4_FLASH_THINKING_LEVEL_MAP,
		input: ["text", "image"],
		cost: { input: 0.3, output: 1.2, cacheRead: 0.006, cacheWrite: 0 },
		contextWindow: 1000000,
		maxTokens: 384000,
		compat: DEEPSEEK_COMPAT,
	},
	{
		id: "deepseek-v4-pro",
		name: "DeepSeek V4 Pro",
		api: "openai-completions",
		baseUrl: "https://api.deepseek.com",
		provider: "deepseek",
		reasoning: true,
		thinkingLevelMap: DEEPSEEK_V4_THINKING_LEVEL_MAP,
		input: ["text"],
		cost: { input: 1.32, output: 3.96, cacheRead: 0.044, cacheWrite: 0 },
		contextWindow: 1000000,
		maxTokens: 384000,
		compat: DEEPSEEK_COMPAT,
	},
];

export default defineProvider({
	id: "deepseek",
	models: () => structuredClone(MODELS),
	compat: {
		"openai-completions": {
			supportsStore: false,
			maxTokensField: "max_tokens",
			requiresReasoningContentOnAssistantMessages: true,
			thinkingFormat: "deepseek",
			supportsStrictMode: true,
		},
	},
	finalize: (model) => {
		// DeepSeek 的 /models 为 Flash 返回 system_prompt_update = "in-history"，为 V4 Pro 返回 "leading-only"。
		// 实测 Flash 保留后续系统消息的位置和已缓存前缀，V4 Pro 将它移入开头的提示词。
		if (model.id === "deepseek-flash") {
			mergeCompat(model as Model<"openai-completions">, { supportsMidConvoSystemMessages: true });
		}
	},
});
