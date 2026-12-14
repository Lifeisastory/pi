// OpenRouter 的 native_finish_reason 保留上游的原始结束原因，
// 同时提供规范化的 OpenAI 风格 finish_reason。
// 保留原值供诊断，识别被 OpenRouter 表示为空 stop 的上游失败。
import type { AssistantMessage } from "../types.ts";

/** 读取 OpenRouter 流式对话补全候选项中可选的 `native_finish_reason`。 */
export function readOpenRouterNativeFinishReason(choice: object): string | undefined {
	// 此字段来自 OpenRouter 的网络响应扩展，OpenAI SDK 的类型未声明。
	const native = (choice as { native_finish_reason?: unknown }).native_finish_reason;
	return typeof native === "string" && native.length > 0 ? native : undefined;
}

/**
 * 消息的停止原因已由 `finishReason` 映射，不再修改。原生结束原因不同时，
 * 写入 `rawStopReason`（如 stop.MALFORMED_RESPONSE，
 * 沿用 openai-responses 的 incomplete.max_output_tokens 格式），
 * 并在错误消息末尾追加原生原因。
 */
export function applyOpenRouterNativeFinishReason(
	message: AssistantMessage,
	finishReason: string,
	nativeReason: string,
): void {
	if (nativeReason === finishReason) return;
	message.rawStopReason = `${finishReason}.${nativeReason}`;
	if (message.stopReason === "error" && message.errorMessage) {
		// 只追加，不替换。重试判断依赖 finish_reason 消息前缀。
		message.errorMessage += ` (native_finish_reason: ${nativeReason})`;
	}
}

/**
 * OpenRouter 返回 `stop` 且 native_finish_reason 为 `MALFORMED_RESPONSE`、没有可见输出时，
 * 将它转换为可重试错误。
 * Gemini 已流式输出推理后发生此暂时故障，OpenRouter 仍可能报告 `stop`，导致轮次只留下思考块便静默结束。
 * 直接匹配 `malformed_response`，避免维护 OpenRouter 未公开的停止原因映射。
 * 其他空回复保留 `stop` 和 `rawStopReason` 供诊断。
 * 错误文本与 OpenRouter 的 “Provider returned an empty response” 使用同一重试规则。
 */
export function flagOpenRouterEmptyStop(message: AssistantMessage, nativeReason: string): void {
	if (message.stopReason !== "stop" || nativeReason.toLowerCase() !== "malformed_response") return;
	const hasVisibleOutput = message.content.some(
		(block) => block.type === "toolCall" || (block.type === "text" && block.text.trim().length > 0),
	);
	if (hasVisibleOutput) return;
	message.stopReason = "error";
	message.errorMessage = `OpenRouter returned an empty response (native_finish_reason: ${nativeReason})`;
}
