import type { Usage } from "../types.ts";

export interface OpenRouterUsageAccounting {
	/** 用户 OpenRouter 账户实际支付的费用。 */
	cost: number | null;
	/** OpenRouter 是否使用了用户的上游提供商密钥。 */
	is_byok: boolean;
	cost_details: {
		/** 通过用户的上游提供商账户结算的推理总费用（若提供）。 */
		upstream_inference_cost: number | null;
		/** 上游处理提示词的费用，包括提供商端的缓存费用。 */
		upstream_inference_prompt_cost: number;
		/** 上游生成回复的费用。 */
		upstream_inference_completions_cost: number;
		/** OpenRouter 收取的 `cost` 中已包含的按量计费服务端工具费用。 */
		server_tool_cost?: number | null;
	} | null;
}

function isValidCost(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/** 通过提供商 ID 识别覆盖了 baseUrl 的 OpenRouter 请求，通过主机名识别区域端点。 */
export function isOpenRouterModel(model: { provider: string; baseUrl: string }): boolean {
	return model.provider === "openrouter" || model.baseUrl.includes("openrouter.ai");
}

/** 响应提供完整有效的计费明细时，用 OpenRouter 实收费用替换目录估算总额。 */
export function applyOpenRouterReportedCost(usage: Usage, reported: OpenRouterUsageAccounting): void {
	if (!isValidCost(reported.cost)) return;

	if (reported.is_byok === false) {
		usage.cost.total = reported.cost;
		usage.cost.totalFromProvider = true;
		return;
	}

	if (reported.is_byok === true) {
		const details = reported.cost_details;
		if (!details) return;
		let upstreamCost: unknown = details.upstream_inference_cost;
		if (upstreamCost === null) {
			if (
				!isValidCost(details.upstream_inference_prompt_cost) ||
				!isValidCost(details.upstream_inference_completions_cost)
			) {
				return;
			}
			upstreamCost = details.upstream_inference_prompt_cost + details.upstream_inference_completions_cost;
		}
		if (!isValidCost(upstreamCost)) return;
		usage.cost.total = reported.cost + upstreamCost;
		usage.cost.totalFromProvider = true;
	}
}
