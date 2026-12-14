// Pi 各宿主共用的提示词缓存预热策略。此处计算刷新时机、请求能否回放和刷新是否划算，宿主负责调度。
import { calculateCost } from "./models.ts";
import type { Api, Model, SimpleStreamOptions, Usage } from "./types.ts";
import { getProviderEnvValue } from "./utils/provider-env.ts";

/** warm 表示发起刷新，stop 表示暂停预热直到下一次真实请求。 */
export type CacheWarmingAction = "warm" | "stop";

/** 请求所属智能体任务仍在运行时为 streaming，结束后为 idle。 */
export type CacheWarmingPhase = "streaming" | "idle";

/** 一次预热决策的输入和结果。 */
export interface CacheWarmingDecision {
	phase: CacheWarmingPhase;
	/** 此次刷新成本为读取提示词缓存的费用加一个输出 token 的费用。 */
	warmCost: number;
	/** 缓存失效后，下一次真实请求的额外费用。 */
	missCost: number;
	/** 估计缓存过期前收到真实请求的概率。 */
	continuationProbability: number;
	/** 期望节省金额为 `continuationProbability * missCost - warmCost`。 */
	expectedSavings: number;
	/** 提示词大小或模型价格未知时为 false。 */
	economicsAvailable: boolean;
	/**
	 * `expectedSavings` 至少达到 `CACHE_WARMING_MINIMUM_EXPECTED_SAVINGS` 时为 warm。
	 */
	action: CacheWarmingAction;
}

/** 从触发预热的真实请求算起，流式预热最长持续时间。 */
export const CACHE_WARMING_MAX_AGE_MS = 60 * 60_000;

/** 空闲越久，续接概率的估算越不可靠，因此空闲预热持续时间较短。 */
export const CACHE_WARMING_MAX_IDLE_AGE_MS = 30 * 60_000;

/** 仅在预计节省金额达到此美元数时刷新。 */
export const CACHE_WARMING_MINIMUM_EXPECTED_SAVINGS = 0.05;

/** 智能体空闲期间、缓存过期前收到真实请求的概率。根据实际使用情况测得，按会话估算并未优于此常数。 */
export const CACHE_WARMING_IDLE_CONTINUATION_PROBABILITY = 0.15;

/** 在有效期经过 90% 时刷新，至少提前 10 秒。 */
export function getCacheWarmingDelayMs(ttlMs: number): number | undefined {
	if (ttlMs <= 10_000) return undefined;
	return Math.max(1, Math.floor(Math.min(ttlMs * 0.9, ttlMs - 10_000)));
}

/** 按请求采用的缓存保留策略，从模型的 `promptCache` 档位读取缓存有效期。该档未设置有效期或禁用缓存时返回 undefined。 */
export function getPromptCacheTtlMs(model: Model<Api>, options: SimpleStreamOptions | undefined): number | undefined {
	const retention =
		options?.cacheRetention ??
		(getProviderEnvValue("PI_CACHE_RETENTION", options?.env) === "long" ? "long" : "short");
	if (retention === "none") return undefined;
	const seconds = model.promptCache?.[retention];
	return seconds === undefined ? undefined : seconds * 1000;
}

/**
 * 检查将输出限制为一个 token 后回放请求能否保持原缓存条目。
 * 不支持自适应思考的 Claude 从 `max_tokens` 推导 `budget_tokens`，回放会改变预算，
 * 而 Anthropic 用预算计算消息缓存键，模型也仍可能思考数千个 token。
 */
export function isCacheWarmingReplayable(model: Model<Api>, options: SimpleStreamOptions | undefined): boolean {
	if (!options?.reasoning || model.api !== "anthropic-messages") return true;
	return (model as Model<"anthropic-messages">).compat?.forceAdaptiveThinking === true;
}

/** 沿用原请求选项，将输出限制为一个 token，禁用重试。刷新会重复上次请求，因此不要覆盖会话在提供商处的线程状态。 */
export function getCacheWarmingRequestOptions<T extends SimpleStreamOptions>(options: T, signal: AbortSignal): T {
	return { ...options, maxTokens: 1, disableContinuation: true, maxRetries: 0, signal };
}

/** 根据当前阶段 `phase` 判断刷新含 `promptTokens` 个提示词 token 的缓存条目是否划算。 */
export function evaluateCacheWarming(
	model: Model<Api>,
	promptTokens: number,
	phase: CacheWarmingPhase,
): CacheWarmingDecision {
	const cacheHitCost = price(model, { cacheRead: promptTokens });
	const cacheMissCost = price(
		model,
		model.cost.cacheWrite > 0 ? { cacheWrite: promptTokens } : { input: promptTokens },
	);
	const warmCost = price(model, { cacheRead: promptTokens, output: 1 });
	const missCost = Math.max(0, cacheMissCost - cacheHitCost);
	const continuationProbability = phase === "idle" ? CACHE_WARMING_IDLE_CONTINUATION_PROBABILITY : 1;
	const economicsAvailable = promptTokens > 0 && (cacheHitCost > 0 || cacheMissCost > 0);
	const expectedSavings = continuationProbability * missCost - warmCost;
	return {
		phase,
		warmCost,
		missCost,
		continuationProbability,
		expectedSavings,
		economicsAvailable,
		action: expectedSavings >= CACHE_WARMING_MINIMUM_EXPECTED_SAVINGS ? "warm" : "stop",
	};
}

function price(
	model: Model<Api>,
	tokens: Partial<Pick<Usage, "input" | "output" | "cacheRead" | "cacheWrite">>,
): number {
	const usage: Usage = {
		input: 0,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: 0,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		...tokens,
	};
	return calculateCost(model, usage).total;
}
