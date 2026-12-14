// 各服务端通用的 OpenAI GPT 模型规则。

import type { Model, ModelCost } from "../../src/types.ts";
import { type ChatModel, mergeCompat, mergeThinking } from "../define.ts";
import { roundCost } from "../sources/models-dev.ts";

export const OPENAI_LONG_CONTEXT_INPUT_THRESHOLD = 272000;

/** 输入超过 272K 个 token 时，OpenAI 按标准输入费率的 2 倍、输出费率的 1.5 倍计费。 */
export function withOpenAiLongContextPricing(cost: ModelCost): ModelCost {
	return {
		...cost,
		tiers: [
			{
				inputTokensAbove: OPENAI_LONG_CONTEXT_INPUT_THRESHOLD,
				input: roundCost(cost.input * 2),
				output: roundCost(cost.output * 1.5),
				cacheRead: roundCost(cost.cacheRead * 2),
				cacheWrite: roundCost(cost.cacheWrite * 2),
			},
		],
	};
}

// 在 models.dev 和透传目录更新前，以 OpenAI 当前价格为准。
// https://developers.openai.com/api/docs/pricing
export const OPENAI_STANDARD_COSTS: Record<string, ModelCost> = {
	"gpt-5.6-luna": { input: 0.2, output: 1.2, cacheRead: 0.02, cacheWrite: 0.25 },
	"gpt-5.6-sol": { input: 4, output: 20, cacheRead: 0.4, cacheWrite: 5 },
	"gpt-5.6-terra": { input: 2, output: 12, cacheRead: 0.2, cacheWrite: 2.5 },
	"gpt-6-astra": { input: 10, output: 50, cacheRead: 1, cacheWrite: 12.5 },
	"gpt-6-luna": { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
	"gpt-6-sol": { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 },
	"gpt-6.1-sol": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
	"gpt-6.1-terra": { input: 1, output: 5, cacheRead: 0.05, cacheWrite: 1.25 },
	"gpt-6.2-astra": { input: 8, output: 40, cacheRead: 0.4, cacheWrite: 10 },
	"gpt-6.2-sol": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
	"gpt-6.3-astra": { input: 8, output: 40, cacheRead: 0.4, cacheWrite: 10 },
};

/**
 * Decisions API 上的 GPT-6 Luna 仅对输入 token 计费，长上下文倍率与对话请求相同。
 * 用量中的 input_tokens 包含缓存读写，费率均与输入相同，单列缓存用量不影响总费用。
 * https://developers.openai.com/api/docs/guides/decisions
 */
export const OPENAI_DECISIONS_COST: ModelCost = withOpenAiLongContextPricing({
	input: 0.1,
	output: 0,
	cacheRead: 0.1,
	cacheWrite: 0.1,
});

/** 支持长上下文阶梯计费的 OpenAI 模型的标准价格。 */
export function openAiStandardCost(id: string): ModelCost {
	return withOpenAiLongContextPricing(OPENAI_STANDARD_COSTS[id]);
}

// GPT-5.5 及更早模型把通过工具搜索或 additional_tools 加载的工具放入同名命名空间。回放其他模型的历史时，
// 缺少命名空间的调用会被拒绝（#11415）。
// 因此沿用 Codex 的做法，从不再有此限制的 GPT-5.6 起启用动态工具加载。
/** 支持工具搜索和 `additional_tools` 的模型。 */
export const OPENAI_TOOL_SEARCH_MODEL_IDS = new Set([
	"gpt-5.6-sol",
	"gpt-5.6-terra",
	"gpt-5.6-luna",
	"gpt-6-astra",
	"gpt-6-sol",
	"gpt-6-luna",
	"gpt-6.1-sol",
	"gpt-6.1-terra",
	"gpt-6.2-astra",
	"gpt-6.2-sol",
	"gpt-6.3-astra",
]);
// OpenAI 文档为 GPT-6 系列定义了 configuration_update。
// Codex 后端也在相同模型上支持它（2026 年 11 月验证）。
// https://developers.openai.com/api/docs/guides/reasoning
/** 接受 configuration_update 输入项来调整推理强度的模型。 */
export const OPENAI_MID_CONVO_EFFORT_MODEL_IDS = new Set([
	"gpt-6-astra",
	"gpt-6-sol",
	"gpt-6-luna",
	"gpt-6.1-sol",
	"gpt-6.1-terra",
	"gpt-6.2-astra",
	"gpt-6.2-sol",
	"gpt-6.3-astra",
]);
/** 对话中途仍接受开发者消息的模型。 */
export const OPENAI_MID_CONVO_MODEL_IDS = new Set([
	"gpt-5.4",
	"gpt-5.4-mini",
	"gpt-5.4-pro",
	"gpt-5.5",
	...OPENAI_TOOL_SEARCH_MODEL_IDS,
]);

export function supportsOpenAiXhigh(modelId: string): boolean {
	return (
		modelId.includes("gpt-5.2") ||
		modelId.includes("gpt-5.3") ||
		modelId.includes("gpt-5.4") ||
		modelId.includes("gpt-5.5") ||
		modelId.includes("gpt-5.6") ||
		modelId.includes("gpt-6")
	);
}

const GPT_6_MODEL_IDS = new Set([
	"gpt-6-astra",
	"gpt-6-sol",
	"gpt-6-luna",
	"gpt-6.1-sol",
	"gpt-6.1-terra",
	"gpt-6.2-astra",
	"gpt-6.2-sol",
	"gpt-6.3-astra",
]);
// 这些 GPT-6 模型拒绝将 reasoning.effort 设为 none，因此无法选择 off。GPT-6.2 和 GPT-6.3 见文档。
// https://developers.openai.com/api/docs/guides/reasoning#reasoning-effort
const GPT_6_NO_NONE_EFFORT_MODEL_IDS = new Set([
	"gpt-6-astra",
	"gpt-6.1-sol",
	"gpt-6.2-astra",
	"gpt-6.2-sol",
	"gpt-6.3-astra",
]);

/** 各服务端 GPT 模型的思考级别。 */
export function applyOpenAiFamilyRules(model: ChatModel): void {
	if (model.api === "openai-responses" && model.id.startsWith("gpt-5")) {
		mergeThinking(model, { off: null });
	}
	if (GPT_6_MODEL_IDS.has(model.id) && model.api === "openai-responses") {
		mergeThinking(model, {
			// 均拒绝 minimal（2026 年 10 月在 Codex 上验证）。
			off: GPT_6_NO_NONE_EFFORT_MODEL_IDS.has(model.id) ? null : "none",
			minimal: null,
			low: "low",
			medium: "medium",
			high: "high",
			xhigh: "xhigh",
			max: "max",
		});
	}
	if (supportsOpenAiXhigh(model.id)) {
		mergeThinking(model, { xhigh: "xhigh" });
	}
	if (
		(model.id.includes("gpt-5.6") || model.id.includes("gpt-6")) &&
		(model.api === "openai-responses" || model.api === "openai-completions")
	) {
		mergeThinking(model, { max: "max" });
	}
	if (model.id.endsWith("gpt-5.5-pro")) {
		mergeThinking(model, { off: null, minimal: null, low: null });
	}
}

/**
 * Responses 端点的自定义语法工具。OpenAI 对早于 GPT-5 的模型（gpt-4.x、gpt-4o、o 系列）拒绝 `type: "custom"` 的工具。
 */
export function enableOpenAiGrammarTools(model: ChatModel): void {
	if (model.api !== "openai-responses") return;
	const match = /^gpt-(\d+)/.exec(model.id);
	if (!match || Number(match[1]) < 5) return;
	mergeCompat(model as Model<"openai-responses">, { supportsOpenAIGrammarTools: true });
}

/**
 * 较新的 OpenAI Responses 模型允许对话中途插入开发者消息。
 * 透传这类消息的代理也会为支持 `additional_tools` 的模型原样转发该输入项。
 */
export function enableOpenAiMidConvoSystemMessages(model: ChatModel, options: { proxy: boolean }): void {
	if (model.api !== "openai-responses") return;
	if (!OPENAI_MID_CONVO_MODEL_IDS.has(model.id)) return;
	mergeCompat(model as Model<"openai-responses">, {
		supportsMidConvoSystemMessages: true,
		...(options.proxy && OPENAI_TOOL_SEARCH_MODEL_IDS.has(model.id) ? { supportsAdditionalTools: true } : {}),
	});
}
