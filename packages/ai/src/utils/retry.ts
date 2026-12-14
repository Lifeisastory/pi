// 区分暂时故障和不可重试的配额等错误，在智能体层提供有次数上限、可取消的退避重试。

import type { AssistantMessage } from "../types.ts";

function buildProviderErrorPattern(patterns: readonly string[]): RegExp {
	return new RegExp(patterns.join("|"), "i");
}

const NON_RETRYABLE_PROVIDER_LIMIT_ERROR_PATTERN = buildProviderErrorPattern([
	// OpenCode Zen API 以 HTTP 429 JSON 错误类型返回 Go 或免费层额度限制。此类限制源于订阅或账户，短暂等待无法恢复。
	"GoUsageLimitError",
	"FreeUsageLimitError",

	// OpenCode Go 达到滚动、每周或每月用量上限后，提示用户启用可用余额支付。
	"Monthly usage limit reached",
	"available balance",

	// 通用配额、预算或账单额度耗尽。insufficient_quota 是 OpenAI 的配额或计费错误码，其他字符串匹配常见网关措辞。
	"insufficient_quota",
	"out of budget",
	"quota exceeded",
	"billing",

	// 通过 ChatGPT 登录时的订阅共享用量上限，通常需数小时才能重置。
	"subscription_sharing_usage_limit_exceeded",
	// 通过 ChatGPT Business 登录时，只有工作区管理员可以调高自己设置的用量上限。
	"subscription_sharing_workplace_individual_usage_limit_exceeded",

	// 智谱 / Z.ai（open.bigmodel.cn）的 1308 错误码表示套餐用量耗尽，返回 HTTP 429，
	// 通常需数小时才会重置（#11537）。
	'"code"\\s*:\\s*"?1308(?![0-9])',

	// Google AI Ultra 套餐的所有模型共享月额度，套餐外模型会返回上限为 0 的 429。
	// 首条匹配 Google 原始额度提示，其他规则匹配 api/google-interactions-errors.ts 添加的补充提示。
	// 原文可能仅为 “429 ... rate limit exceeded”。
	"reached (?:your monthly|today's) .*?(?:allowance|limit)",
	"Monthly Google AI Ultra allowance reached",
	"is not available on the Google AI Ultra plan",
]);

const RETRYABLE_PROVIDER_ERROR_PATTERN = buildProviderErrorPattern([
	// 通用的提供商负载、HTTP 状态码和服务端暂时故障。
	"overloaded",
	"server_busy",
	"servers are currently busy",
	"currently experiencing high demand",
	"model is at capacity",
	// 请求在提供商队列中等待超时，例如 sference 提示排队 73.4 秒、超过模型允许的 60 秒，并建议按指定延迟重试。
	"admission ceiling",
	"rate.?limit",
	"too many requests",
	// formatBedrockError 为 ThrottlingException 使用此前缀。
	"^throttling error:",
	// OpenAI 的 429 slow_down（Codex）和阿里云 Qwen 的限流提示（#12240、#2952）。
	"rate increased too quickly",
	// 避免误匹配较长单词或数字中的状态码，如请求 ID 或字节数（#11057）。
	// Cloudflare 的 520、524 和 525 分别表示未知错误、超时、与提供商源站的 TLS 握手失败，常见于源站重启期间。
	"(?<![a-z0-9])(?:429|500|502|503|504|520|524|525)(?![a-z0-9])",
	// 也匹配 “The service is temporarily unavailable”（#10965）。
	"service.?(?:is.?)?(?:temporarily.?)?unavailable",
	// 匹配网关的 “The provider is temporarily unavailable. Retry shortly.” 等提示（#12227）。
	// 必须包含 temporarily，单纯的 provider unavailable 往往表示持续性的路由错误。
	"provider.?(?:is.?)?temporarily.?unavailable",
	"server.?error",
	"internal.?error",

	// 包装层或提供商转述的上游暂时故障，如 OpenRouter 的 “Provider returned error”（#2264）和网关的 “The upstream provider returned an error”（#10842）。
	"provider.?returned.?(?:an.?)?error",
	// Anthropic 内部错误在流开始前以 HTTP 500 返回，开始后以不含状态码的事件返回，
	// 如 api_error 中的 “Unable to complete this request right now. Please try again.”。
	// 部分网关也沿用这种格式表示上游故障。
	'"type"\\s*:\\s*"api_error"',
	"exceeded request buffer limit while retrying upstream",
	// 网关转发上游响应流失败，表现为不带错误码的 OpenAI Responses response.failed 事件（#10920）。
	"unable to forward upstream",
	// 通过 response.failed 错误码转述的其他网关上游故障（#10920）。
	"upstream.?request.?failed",
	"upstream_stream_read_error",
	"stream was interrupted",
	"http/?2 stream failed",
	// 例如 “upstream_error: upstream SSE stream failed”（#12605）。
	"upstream.?sse.?stream.?failed",

	// 网络、代理和 fetch 传输故障，包括 OpenAI Codex 原生 fetch 返回的 “upstream connect”、“connection refused”、“reset before headers”（#733），
	// 以及 OpenRouter 连接中断（#3317）。
	"network.?error",
	"connection.?error",
	"connection.?refused",
	"connection.?lost",
	// 网关在流中途断开，例如 “Connection closed.”（#12064）。
	"connection.?closed",
	"other side closed",
	"fetch failed",
	// node-fetch 系统错误，如 google-vertex 刷新 Google ADC OAuth 令牌时的错误。
	// 原因字段通常为空（#10996）。
	"request to \\S+ failed, reason:",
	"getaddrinfo",
	// 传输层可能只报告 Node.js 套接字错误码，
	// 如 “read ECONNRESET”、“write EPIPE” 或 “connect ETIMEDOUT 1.2.3.4:443”（#12128）。
	// 避免匹配较长标识符中的片段。
	"(?<![a-z0-9_])(?:ECONNRESET|ECONNABORTED|ECONNREFUSED|ETIMEDOUT|EPIPE)(?![a-z0-9_])",
	"connection reset by peer",
	"ENOTFOUND",
	"EAI_AGAIN",
	"upstream.?connect",
	"reset before headers",
	"socket hang up",
	"socket connection was closed",
	"timed? out",
	"timeout",
	"terminated",

	// WebSocket 传输可能直接返回连接关闭或错误文本，而非 HTTP 或 fetch 消息。
	"websocket.?closed",
	"websocket.?error",
	// Codex WebSocket 连接最长保留 60 分钟。
	// 超限时报告 websocket_connection_limit_reached 或 “Responses websocket connection limit reached”。
	// 重试可新建连接（#12124）。
	"websocket.?connection.?limit.?reached",

	// SDK 和传输层的流提前结束。Anthropic 可能报告 “stream ended without ...” 或 “Anthropic stream ended before message_stop”（#4433），
	// Bedrock/Smithy 可能报告 HTTP/2 无响应（#3594）。
	"ended without",
	"stream ended before message_stop",
	"stream ended before a terminal response event",
	"http2 request did not get a response",
	// 兼容 OpenAI 的流以 finish_reason: "error" 结束。OpenRouter 在上游流中途失败时发送此值，参见 openai-completions.ts 中的 mapStopReason。
	"provider finish_reason: error",
	// Mistral 暂时性服务故障返回 finish_reason: "error"，参见 mistral-conversations.ts 中的 mapChatStopReason（#10487）。
	"provider stopped with: error",
	// 原生 google-generative-ai 和 google-vertex 适配器收到的 Gemini 暂时性 MALFORMED_RESPONSE 停止原因（#12622）。
	"provider stopped with: malformed_response",
	// OpenRouter 返回 “Provider returned an empty response”，或包装上游提前结束的错误，
	// 如 “Upstream error from Relace: The model stopped before completing the response.”。
	"returned an empty response",
	"stopped before completing the response",
	// 包装 Codex CLI 的代理转发流中途断开的错误，
	// 如 “stream disconnected before completion: stream closed before response.completed”（#11057）。
	"stream disconnected before completion",
	// Magpie 网关转发 Anthropic 上游流被截断的错误，
	// 如 “Claude Code's stream from Anthropic was cut short after the reply had begun”（#11879）。
	"cut short after the reply had begun",
	// 网关以不含状态码的 SSE event: error 帧报告流中途失败，
	// 如 “The provider ended the response before it was complete.”（#12227）。
	"ended the response before it was complete",
	"connection to the provider was reset",
	"reported a failure while generating the response",
	// Node.js 的 ERR_HTTP2_STREAM_CANCEL 表示请求发送前 HTTP/2 会话已断开，
	// 如 Bedrock SDK 会话超过 5 分钟超时（#10379）。
	"pending stream has been canceled",

	// 提供商要求的重试延迟超出上限时交给外层重试策略处理，以便调用方展示或中断等待（#1123）。
	"retry delay",

	// OpenAI Responses 和 Bedrock 在流式异常中明确建议重试（#6019）。
	"you can retry your request",
	"try your request again",
	"please retry your request",
	// recursive 的 “Unable to process request. Repeat the request later.”。
	"repeat the request later",

	// 使用 gRPC 的提供商，如 NVIDIA NIM。
	"ResourceExhausted",

	// 通过 ChatGPT 登录时，用量或用户数据暂不可用。用量错误可能在流中途出现，消息中没有 HTTP 503。
	"subscription_sharing_usage_unavailable",
	"subscription_sharing_user_unavailable",
]);

/**
 * 有限次数的指数退避重试，延迟为 `baseDelayMs * 2^(attempt-1)`。
 * `maxAgentDelayMs` 限制每次延迟，默认为 60 秒。
 * 与代码智能体的 `settings.retry`（`enabled`、`maxRetries`、`baseDelayMs`、`maxAgentDelayMs`）一致。
 * 错误分类和重试循环放在一起，便于 SDK 和其他调用方复用。
 */
export interface RetryPolicy {
	enabled: boolean;
	/** 最大重试次数，0 表示不重试。首次调用不计入重试。 */
	maxRetries: number;
	/** 基础延迟，单位为毫秒。加入随机抖动前按 `baseDelayMs * 2^(attempt-1)` 计算。 */
	baseDelayMs: number;
	/** 智能体层的可选重试延迟上限，单位为毫秒，默认为 60 秒。 */
	maxAgentDelayMs?: number;
}

export const DEFAULT_MAX_AGENT_RETRY_DELAY_MS = 60_000;

export function retryDelayMs(policy: Pick<RetryPolicy, "baseDelayMs" | "maxAgentDelayMs">, attempt: number): number {
	const delay = policy.baseDelayMs * 2 ** Math.max(0, attempt - 1);
	const safeDelay = Number.isSafeInteger(delay) ? delay : Number.MAX_SAFE_INTEGER;
	return Math.min(safeDelay, policy.maxAgentDelayMs ?? DEFAULT_MAX_AGENT_RETRY_DELAY_MS);
}

/** {@link retryAssistantCall} 每次重试前后调用的可选回调。 */
export interface RetryCallbacks {
	/** 每次重试进入退避等待前触发，序号从 1 开始。 */
	onRetryScheduled?: (
		attempt: number,
		maxAttempts: number,
		delayMs: number,
		errorMessage: string,
	) => void | Promise<void>;
	/** 退避等待结束、即将再次调用时触发。 */
	onRetryAttemptStart?: () => void | Promise<void>;
	/** 循环结束时触发一次，后续调用正常完成才算成功。 */
	onRetryFinished?: (success: boolean, attempt: number, finalError?: string) => void | Promise<void>;
}

class RetrySleepAbortError extends Error {
	constructor() {
		super("Aborted");
	}
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		if (signal?.aborted) {
			reject(new RetrySleepAbortError());
			return;
		}
		const onAbort = () => {
			clearTimeout(timeout);
			reject(new RetrySleepAbortError());
		};
		const timeout = setTimeout(() => {
			signal?.removeEventListener("abort", onAbort);
			resolve();
		}, ms);
		signal?.addEventListener("abort", onAbort, { once: true });
	});
}

/**
 * 执行一次生成助手消息的调用，对暂时性错误进行有限重试。
 * - 成功立即返回。取消后停止重试，若已安排重试则报告未成功。退避期间取消也统一返回已中止的 `AssistantMessage`。
 * - {@link isRetryableAssistantError} 判定为不可重试的错误（包括配额或账单额度耗尽）立即返回。
 * - 其余错误按指数退避最多重试 `maxRetries` 次。等待前触发 `onRetryScheduled`，等待结束后、再次调用前触发 `onRetryAttemptStart`。无论成功、次数耗尽还是中途取消，结束时均只触发一次 `onRetryFinished`。
 * `policy` 为 undefined 或禁用时原样返回首次结果，等同于直接调用 `produce()`。
 */
export async function retryAssistantCall(
	produce: () => Promise<AssistantMessage>,
	policy: RetryPolicy | undefined,
	signal: AbortSignal | undefined,
	callbacks?: RetryCallbacks,
): Promise<AssistantMessage> {
	const maxAttempts = policy?.enabled ? policy.maxRetries : 0;

	let attempt = 0;
	let lastRetry: { attempt: number; errorMessage: string } | undefined;
	for (;;) {
		const response = await produce();

		// 取消会终止执行且不算成功。已取消的消息绝不重试。
		if (response.stopReason === "aborted") {
			if (lastRetry) await callbacks?.onRetryFinished?.(false, lastRetry.attempt);
			return response;
		}

		// 既未出错也未取消，原样返回成功响应。
		if (response.stopReason !== "error") {
			if (lastRetry) await callbacks?.onRetryFinished?.(true, lastRetry.attempt);
			return response;
		}

		// 不可重试或重试次数耗尽，返回最后的错误消息。
		if (attempt >= maxAttempts || !isRetryableAssistantError(response)) {
			if (lastRetry) await callbacks?.onRetryFinished?.(false, lastRetry.attempt, response.errorMessage);
			return response;
		}

		attempt++;
		lastRetry = { attempt, errorMessage: response.errorMessage || "Unknown error" };
		const delayMs = retryDelayMs(policy!, attempt);
		await callbacks?.onRetryScheduled?.(attempt, maxAttempts, delayMs, lastRetry.errorMessage);

		// 将退避期间的取消转换为与提供商流中断一致的 AssistantMessage 结构，调用方无需区分取消时机。
		try {
			await sleep(delayMs, signal);
		} catch (error) {
			await callbacks?.onRetryFinished?.(false, attempt, lastRetry.errorMessage);
			if (error instanceof RetrySleepAbortError) {
				const { errorMessage: _errorMessage, ...rest } = response;
				return { ...rest, stopReason: "aborted" };
			}
			throw error;
		}
		await callbacks?.onRetryAttemptStart?.();
	}
}

/**
 * 判断助手消息是否因提供商或传输层暂时故障而失败，供调用方决定是否重启最后的助手轮次。
 * 这里只做分类。调用方应先单独处理上下文溢出，再按自己的次数限制、退避和报告策略重启轮次。
 */
export function isRetryableAssistantError(message: AssistantMessage): boolean {
	if (message.stopReason !== "error" || !message.errorMessage) return false;
	const errorMessage = message.errorMessage;
	if (NON_RETRYABLE_PROVIDER_LIMIT_ERROR_PATTERN.test(errorMessage)) return false;
	return RETRYABLE_PROVIDER_ERROR_PATTERN.test(errorMessage);
}
