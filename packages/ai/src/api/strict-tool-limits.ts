import { registerSessionResourceCleanup } from "../session-resources.ts";

/**
 * Claude 在 Anthropic API 和 Bedrock 上对严格工具超限的请求会返回以下错误之一。
 * 实测上限为 20 个严格工具，且全部严格工具的可选参数或联合类型参数合计最多 16 个。
 */
const STRICT_TOOL_LIMIT_ERROR_MESSAGES = [
	"The compiled grammar is too large",
	"Too many strict tools (",
	"Schemas contains too many parameters with union types (",
];

/** 提供商错误消息表明严格工具超限时返回 true。 */
export function isStrictToolLimitErrorMessage(message: string): boolean {
	return STRICT_TOOL_LIMIT_ERROR_MESSAGES.some((limitMessage) => message.includes(limitMessage));
}

/**
 * 记录因严格工具超限而被 Claude 拒绝的会话。后续请求对 `strict: "prefer"` 工具直接使用非严格模式。
 * 轮次间工具集很少变化，重试严格模式通常只会再次失败，切回严格模式还会改变工具定义并导致提示词缓存失效。
 * Anthropic 和 Bedrock 使用相同限制，共享这些记录。
 */
const sessionsOverStrictToolLimits = new Set<string>();
const MAX_SESSIONS_OVER_STRICT_TOOL_LIMITS = 10_000;

/**
 * 记录会话的严格工具已超出 Claude 限制，缺少会话时跳过。
 * 最多保留 `MAX_SESSIONS_OVER_STRICT_TOOL_LIMITS` 个会话。
 * 会话结束时通常由 `cleanupSessionResources(sessionId)` 释放记录。
 * 上限可约束不执行清理的调用方的内存占用，被淘汰的会话最多再经历一次拒绝。
 */
export function markStrictToolLimitsExceeded(sessionId: string | undefined): void {
	if (sessionId === undefined) return;
	sessionsOverStrictToolLimits.add(sessionId);
	if (sessionsOverStrictToolLimits.size > MAX_SESSIONS_OVER_STRICT_TOOL_LIMITS) {
		const oldest = sessionsOverStrictToolLimits.values().next().value;
		if (oldest !== undefined) sessionsOverStrictToolLimits.delete(oldest);
	}
}

/** 本会话曾因严格工具超出 Claude 限制被拒绝时返回 true。 */
export function hasExceededStrictToolLimits(sessionId: string | undefined): boolean {
	return sessionId !== undefined && sessionsOverStrictToolLimits.has(sessionId);
}

registerSessionResourceCleanup((sessionId) => {
	if (sessionId) sessionsOverStrictToolLimits.delete(sessionId);
	else sessionsOverStrictToolLimits.clear();
});
