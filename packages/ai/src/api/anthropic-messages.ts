// 适配 Anthropic Messages，按模型能力处理思考、缓存和工具变更，并将服务端事件转换为统一消息流。

import Anthropic from "@anthropic-ai/sdk";
import type {
	BetaInputTransformation,
	BetaStopReason,
	BetaTool,
	BetaCacheControlEphemeral as CacheControlEphemeral,
	BetaContentBlockParam as ContentBlockParam,
	MessageCreateParamsStreaming,
	BetaMessageParam as MessageParam,
	BetaRawMessageStreamEvent as RawMessageStreamEvent,
	BetaRefusalStopDetails as RefusalStopDetails,
} from "@anthropic-ai/sdk/resources/beta/messages/messages.js";
import { calculateCost } from "../models.ts";
import { registerSessionResourceCleanup } from "../session-resources.ts";
import type {
	Api,
	AssistantMessage,
	CacheRetention,
	ImageContent,
	Message,
	Model,
	ProviderEnv,
	ProviderHeaders,
	SimpleStreamOptions,
	StopReason,
	StreamFunction,
	StreamOptions,
	TextContent,
	Tool,
	ToolResultMessage,
} from "../types.ts";
import { appendAssistantMessageDiagnostic } from "../utils/diagnostics.ts";
import { withCauseDetail } from "../utils/error-body.ts";
import { AssistantMessageEventStream } from "../utils/event-stream.ts";
import { shortHash } from "../utils/hash.ts";
import { headersToRecord } from "../utils/headers.ts";
import { type ClientIdentity, getIdentityHeaders } from "../utils/identity.ts";
import { parseJsonWithRepair } from "../utils/json-parse.ts";
import {
	applyOpenRouterReportedCost,
	isOpenRouterModel,
	type OpenRouterUsageAccounting,
} from "../utils/openrouter-cost.ts";
import { getProviderEnvValue } from "../utils/provider-env.ts";
import { retryProviderRequest } from "../utils/provider-retry.ts";
import { sanitizeSurrogates } from "../utils/sanitize-unicode.ts";
import { type ServerSentEvent, SseDecoder } from "../utils/sse.ts";
import { ToolCallArgumentsStream } from "../utils/streaming-json.ts";
import { getSystemMessageText, renderSystemMessageUpdate } from "../utils/text.ts";
import {
	getCurrentTools,
	getInitialSystemMessage,
	resolveTranscript,
	type TranscriptContext,
} from "../utils/transcript.ts";

import {
	getJsonSchemaToolParameters,
	prefersJsonSchemaStrictSampling,
	resolveJsonSchemaStrictSampling,
	type UnsupportedStrictSchemaKeywordCheck,
} from "./constrained-sampling.ts";
import { adjustMaxTokensForThinking, buildBaseOptions, clampMaxTokensToContext } from "./simple-options.ts";
import {
	hasExceededStrictToolLimits,
	isStrictToolLimitErrorMessage,
	markStrictToolLimitsExceeded,
} from "./strict-tool-limits.ts";
import { splitErrorToolResultImages, transformMessages } from "./transform-messages.ts";

/** 解析缓存保留偏好，默认 short。为兼容旧配置读取 PI_CACHE_RETENTION。 */
function resolveCacheRetention(cacheRetention?: CacheRetention, env?: ProviderEnv): CacheRetention {
	if (cacheRetention) {
		return cacheRetention;
	}
	if (getProviderEnvValue("PI_CACHE_RETENTION", env) === "long") {
		return "long";
	}
	return "short";
}

function getCacheControl(
	model: Model<"anthropic-messages">,
	cacheRetention?: CacheRetention,
	env?: ProviderEnv,
): { retention: CacheRetention; cacheControl?: CacheControlEphemeral } {
	const retention = resolveCacheRetention(cacheRetention, env);
	if (retention === "none") {
		return { retention };
	}
	const ttl = retention === "long" && getAnthropicCompat(model).supportsLongCacheRetention ? "1h" : undefined;
	return {
		retention,
		cacheControl: { type: "ephemeral", ...(ttl && { ttl }) },
	};
}

function convertImageBlock(image: ImageContent) {
	return {
		type: "image" as const,
		source: {
			type: "base64" as const,
			media_type: image.mimeType as "image/jpeg" | "image/png" | "image/gif" | "image/webp",
			data: image.data,
		},
	};
}

/** 将内容块转换为 Anthropic API 格式。 */
function convertContentBlocks(content: (TextContent | ImageContent)[]):
	| string
	| Array<
			| { type: "text"; text: string }
			| {
					type: "image";
					source: {
						type: "base64";
						media_type: "image/jpeg" | "image/png" | "image/gif" | "image/webp";
						data: string;
					};
			  }
	  > {
	// 纯文本块直接拼接为字符串。
	const hasImages = content.some((c) => c.type === "image");
	if (!hasImages) {
		return sanitizeSurrogates(content.map((c) => (c as TextContent).text).join("\n"));
	}

	// 有图片时转换为内容块数组。
	const blocks = content.map((block) => {
		if (block.type === "text") {
			return {
				type: "text" as const,
				text: sanitizeSurrogates(block.text),
			};
		}
		return convertImageBlock(block);
	});

	// 只有图片时补一个文本占位块。
	const hasText = blocks.some((b) => b.type === "text");
	if (!hasText) {
		blocks.unshift({
			type: "text" as const,
			text: "(see attached image)",
		});
	}

	return blocks;
}

export type AnthropicEffort = "low" | "medium" | "high" | "xhigh" | "max";

export type AnthropicThinkingDisplay = "summarized" | "omitted";

const FINE_GRAINED_TOOL_STREAMING_BETA = "fine-grained-tool-streaming-2025-05-14";
const INTERLEAVED_THINKING_BETA = "interleaved-thinking-2025-05-14";
const SERVER_SIDE_FALLBACK_BETA = "server-side-fallback-2026-07-01";
const MID_CONVERSATION_OUTPUT_CONFIG_BETA = "mid-conversation-output-config-2026-07-01";
const THINKING_BINDING_CONTROLS_BETA = "thinking-binding-controls-2026-08-01";
const INLINE_TOOLS_BETA = "inline-tools-2026-09-15";
const MESSAGE_THREADS_BETA = "message-threads-2026-08-12";

/**
 * 启用原生工具变更时，始终声明同一个延迟加载的占位工具。
 * Anthropic 会为对话中途变更工具添加隐藏提示词，首个请求就声明占位工具可将它纳入缓存前缀，否则首次变更会导致缓存完全失效（实测）。
 * 该工具永不激活，对模型不可见。
 */
const DEFERRED_TOOL_PLACEHOLDER: BetaTool = {
	name: "__pi_deferred_placeholder__",
	description: "Reserved placeholder. Never available. Never call this.",
	input_schema: { type: "object", properties: {}, required: [] },
	defer_loading: true,
};

function shouldUseServerSideFallbackBeta(model: Model<"anthropic-messages">): boolean {
	return (model.compat?.allowedFallbackModels?.length ?? 0) > 0;
}

function getAnthropicCompat(model: Model<"anthropic-messages">) {
	const isOpenRouter = model.provider === "openrouter" || model.baseUrl.includes("openrouter.ai");
	return {
		supportsEagerToolInputStreaming: model.compat?.supportsEagerToolInputStreaming ?? true,
		supportsLongCacheRetention: model.compat?.supportsLongCacheRetention ?? true,
		sendSessionAffinityHeaders: model.compat?.sendSessionAffinityHeaders ?? isOpenRouter,
		sessionAffinityFormat: model.compat?.sessionAffinityFormat ?? (isOpenRouter ? "openrouter" : undefined),
		supportsCacheControlOnTools: model.compat?.supportsCacheControlOnTools ?? true,
		supportsTemperature: model.compat?.supportsTemperature ?? true,
		allowEmptySignature: model.compat?.allowEmptySignature ?? false,
		supportsStrictTools: model.compat?.supportsStrictTools ?? false,
		supportsMidConvoSystemMessages: model.compat?.supportsMidConvoSystemMessages ?? false,
		supportsMidConvoToolChanges: model.compat?.supportsMidConvoToolChanges ?? false,
		// 若网关丢弃未知字段，continue 会悄悄丢失前文。默认仅向 Anthropic 自有端点发送，等代理普遍透传 thread 字段后再放宽限制。
		supportsMessageThreads: model.compat?.supportsMessageThreads ?? model.baseUrl.includes("api.anthropic.com"),
	};
}

/**
 * 服务端按对话线程保存历史，后续请求可从上一条回复继续，只发送新增消息。
 * Pi 仍构建完整请求。`prepareThreadRequest()` 对照同一会话的上次请求，仅在前文不变时发送增量。
 */
type ThreadParam = { type: "create" } | { type: "continue"; previous_message_id: string };

/** 锁定版本的 SDK 类型尚未包含 `thread` 请求字段。 */
type ThreadedParams = MessageCreateParamsStreaming & { thread?: ThreadParam };

interface ThreadEntry {
	/** 上次实际发送的完整请求加上转换后的回复所包含的消息数。 */
	prefixCount: number;
	/** 用 `hashThreadPrefix()` 计算的请求设置和上述消息的哈希。 */
	prefixHash: string;
	/** 续接所依据的回复 ID。 */
	replyId: string;
}

/** 逐会话记录下次续接位置。端点拒绝线程后记为 off。 */
const threadState = new Map<string, ThreadEntry | "off">();
const MAX_THREAD_STATE_ENTRIES = 10_000;

/** 可通过新建线程恢复的 `continue` 错误，包括过期、并发冲突和固定设置变更。 */
const NEW_THREAD_ERRORS: ReadonlySet<string> = new Set([
	"thread_not_found",
	"thread_already_continued",
	"thread_continue_in_flight",
	"thread_fingerprint_mismatch",
]);

/**
 * 更新会话的线程状态，最多保留 `MAX_THREAD_STATE_ENTRIES` 个会话。
 * 代码智能体会在会话结束时调用 `cleanupSessionResources(sessionId)` 释放状态。
 * 此上限也能限制未做清理的调用方的内存占用，例如为每段对话分配新 `sessionId` 的服务器。
 * 优先淘汰最久未更新的会话，服务端线程通常在空闲几分钟后已过期，即使未过期，下次请求也只需新建线程。
 */
function setThreadState(sessionId: string, value: ThreadEntry | "off"): void {
	// 重新插入以维持 Map 中最旧条目在前的淘汰顺序。
	threadState.delete(sessionId);
	threadState.set(sessionId, value);
	if (threadState.size > MAX_THREAD_STATE_ENTRIES) {
		const oldest = threadState.keys().next().value;
		if (oldest !== undefined) threadState.delete(oldest);
	}
}

registerSessionResourceCleanup((sessionId) => {
	if (sessionId) threadState.delete(sessionId);
	else threadState.clear();
});

/**
 * 计算续接依赖的固定设置与服务端已有消息的哈希。
 * 1. 设置包括原端点和固定请求字段。线程仅在同一端点有效。`continue` 省略 `system` 和 `tools`，
 * 沿用服务端记录，因此只能在此发现它们及其缓存标记的变化。
 * 其他固定字段发生变化会触发 `thread_fingerprint_mismatch`，提前检查可省去一次失败请求。即使漏检，
 * 服务端拒绝后也会新建线程。
 * 2. 先规范化消息，使 API 语义相同的消息产生相同哈希。
 */
function hashThreadPrefix(
	model: Model<"anthropic-messages">,
	params: MessageCreateParamsStreaming,
	messages: readonly unknown[],
): string {
	const { system, tools, thinking, output_config, tool_choice, betas, fallbacks } = params;
	const settings = JSON.stringify([
		model.provider,
		model.baseUrl,
		params.model,
		system,
		tools,
		thinking,
		output_config,
		tool_choice,
		betas,
		fallbacks,
	]);
	const conversation = JSON.stringify(messages, (key, value: unknown) => {
		// 缓存标记不改变消息语义，但会移动。Pi 始终标记最新消息，上次请求中的标记会被移走。扩展也能在任意位置添加标记。
		if (key === "cache_control") return undefined;
		// 为附加缓存标记，最新用户消息的字符串会转成单个文本块。下次请求又会发送原字符串，两种形式语义相同。
		if (key === "content" && typeof value === "string") return [{ type: "text", text: value }];
		return value;
	});
	return shortHash(settings + conversation);
}

interface PreparedThreadRequest {
	sessionId: string;
	body: ThreadedParams;
}

function createThreadRequest(sessionId: string, params: MessageCreateParamsStreaming): PreparedThreadRequest {
	return { sessionId, body: { ...params, thread: { type: "create" } } };
}

function prepareThreadRequest(
	model: Model<"anthropic-messages">,
	sessionId: string,
	params: MessageCreateParamsStreaming,
): PreparedThreadRequest | undefined {
	const state = threadState.get(sessionId);
	if (state === "off") return undefined;
	if (
		state !== undefined &&
		params.messages.length > state.prefixCount &&
		hashThreadPrefix(model, params, params.messages.slice(0, state.prefixCount)) === state.prefixHash
	) {
		// 每条回复只能续接一次。删除记录也能阻止并发请求重复尝试。
		threadState.delete(sessionId);
		const { system: _system, tools: _tools, ...rest } = params;
		return {
			body: {
				...rest,
				messages: params.messages.slice(state.prefixCount),
				thread: { type: "continue", previous_message_id: state.replyId },
			},
			sessionId,
		};
	}
	return createThreadRequest(sessionId, params);
}

/** Anthropic 在线程拒绝响应的 `error.details` 中返回的 `error_code`。 */
function getThreadErrorCode(error: InstanceType<typeof Anthropic.APIError>): string | undefined {
	const body = error.error as { error?: { details?: { error_code?: unknown } } } | undefined;
	const code = body?.error?.details?.error_code;
	return typeof code === "string" ? code : undefined;
}

/**
 * 发送线程请求。仅当流尚未开始且服务端拒绝线程时，才完整重发一次。
 * 旧线程无法续接则新建线程；端点不支持线程则省略 `thread`，并在本会话中停用线程。其他错误向上传递。
 * 返回响应和实际产生该响应的线程请求（若有）。
 */
async function sendThreadRequest(
	thread: PreparedThreadRequest,
	params: MessageCreateParamsStreaming,
	send: (body: ThreadedParams) => Promise<Response>,
	output: AssistantMessage,
	signal: AbortSignal | undefined,
): Promise<{ response: Response; thread: PreparedThreadRequest | undefined }> {
	try {
		return { response: await send(thread.body), thread };
	} catch (error) {
		if (signal?.aborted || !(error instanceof Anthropic.APIError)) throw error;
		const errorCode = getThreadErrorCode(error);
		const startNewThread = errorCode !== undefined && NEW_THREAD_ERRORS.has(errorCode);
		// 端点无法为当前请求建立线程，或不识别 thread 字段而拒绝请求且未提供错误码。
		// 例如 anthropic-beta 缺少线程测试标志时，
		// 会返回 thread: Extra inputs are not permitted。
		const threadsUnsupported =
			errorCode === "thread_unsupported_request" ||
			(errorCode === undefined && error.status === 400 && error.message.includes("thread"));
		// 提示词过长、模型未知、严格工具限制等其他错误与线程无关，重发仍会失败。
		if (!startNewThread && !threadsUnsupported) throw error;
		// 在重发前记录，确保重发失败时设置仍生效。
		appendAssistantMessageDiagnostic(output, {
			type: "anthropic_thread_fallback",
			timestamp: Date.now(),
			error: { message: error.message },
			details: { reason: errorCode ?? String(error.status) },
		});
		if (startNewThread) {
			const created = createThreadRequest(thread.sessionId, params);
			return { response: await send(created.body), thread: created };
		}
		// 已启用线程测试功能时，省略 thread 即为普通请求。
		const response = await send(params);
		setThreadState(thread.sessionId, "off");
		return { response, thread: undefined };
	}
}

/** 记录下一次请求的续接位置。`params` 是完整请求，`thread` 为对应线程请求，`output` 是成功返回的回复。 */
function recordThreadReply(
	model: Model<"anthropic-messages">,
	thread: PreparedThreadRequest,
	params: MessageCreateParamsStreaming,
	output: AssistantMessage,
	allowEmptySignature: boolean,
): void {
	// 只有回退模型作答时才设置 responseModel。服务端不存储这类回复，因此无法续接。
	if (output.responseId === undefined || output.responseModel !== undefined) return;
	// 按下次请求的方式转换回复，只保留助手消息。transformMessages 会为末尾的工具调用补占位结果。
	const reply = convertMessages(
		transformMessages([output], model, normalizeToolCallId),
		undefined,
		allowEmptySignature,
	).messages.filter((message) => message.role === "assistant");
	const prefix = [...params.messages, ...reply];
	setThreadState(thread.sessionId, {
		prefixCount: prefix.length,
		prefixHash: hashThreadPrefix(model, params, prefix),
		replyId: output.responseId,
	});
}

export interface AnthropicOptions extends StreamOptions {
	/**
	 * 启用扩展思考。自适应模型自行决定何时思考及思考量，旧模型使用 thinkingBudgetTokens 预算。
	 * 默认 undefined，只有调用方显式指定或 `streamSimple()` 映射简化的思考级别时才发送。
	 */
	thinkingEnabled?: boolean;
	/** 旧模型的扩展思考 token 预算，自适应模型忽略此项。`thinkingEnabled` 为 true 且未提供预算时默认为 1024。 */
	thinkingBudgetTokens?: number;
	/**
	 * 自适应模型的推理强度，旧模型忽略此项。默认省略，除非 `streamSimple()` 映射了思考级别。
	 * - max：始终思考且不限量（仅 Opus 4.6）。
	 * - xhigh：最高推理级别（Opus 4.7 及后续版本、Fable 5）。
	 * - high：始终进行深入推理。
	 * - medium：适度思考，可跳过简单问题。
	 * - low：尽量少思考，跳过简单任务。
	 */
	effort?: AnthropicEffort;
	/**
	 * 控制 API 返回思考内容的方式。
	 * - summarized：思考块包含思考摘要。
	 * - omitted：thinking 字段为空，但保留加密签名以便多轮续接。界面不展示思考内容时可缩短正文首个 token 的等待时间。
	 * Anthropic 对 Claude Opus 4.7 和 Claude Mythos Preview 默认使用 omitted。
	 * 为与早期 Claude 4 模型一致，此处启用思考时默认 summarized，可显式指定 omitted。
	 */
	thinkingDisplay?: AnthropicThinkingDisplay;
	/** 非自适应模型是否发送交错思考测试请求头，默认为 true。自适应模型内置此功能，始终省略该请求头。 */
	interleavedThinking?: boolean;
	/**
	 * Anthropic 工具选择策略。字符串对应内置选项，`{ type: "tool", name }` 强制选择指定工具。默认省略，由 Anthropic 决定（目前等同 auto）。
	 */
	toolChoice?: "auto" | "any" | "none" | { type: "tool"; name: string };
	/** 传入预先构建的客户端后跳过内部构造，可注入使用相同消息 API 的 `AnthropicVertex` 等 SDK 客户端。 */
	client?: Anthropic;
}

function mergeHeaders(...headerSources: (ProviderHeaders | undefined)[]): ProviderHeaders {
	const merged: ProviderHeaders = {};
	for (const headers of headerSources) {
		if (headers) {
			Object.assign(merged, headers);
		}
	}
	return merged;
}

function hasHeader(headers: ProviderHeaders | undefined, name: string): boolean {
	if (!headers) return false;
	const expected = name.toLowerCase();
	for (const [key, value] of Object.entries(headers)) {
		if (key.toLowerCase() === expected && value !== null && value.trim().length > 0) return true;
	}
	return false;
}

function hasRequestAuth(apiKey: string | undefined, headers: ProviderHeaders | undefined): boolean {
	return (
		!!apiKey ||
		hasHeader(headers, "authorization") ||
		hasHeader(headers, "x-api-key") ||
		hasHeader(headers, "cf-aig-authorization")
	);
}

function assertRequestAuth(provider: string, apiKey: string | undefined, headers: ProviderHeaders | undefined): void {
	if (!hasRequestAuth(apiKey, headers)) throw new Error(`No API key for provider: ${provider}`);
}

/**
 * 禁止 Anthropic SDK 客户端自行解析凭据（ANTHROPIC_PROFILE 配置文件、联合身份环境变量等）。
 * 否则使用请求头认证并设置 `apiKey: null, authToken: null` 时，
 * SDK 仍会绕过 Pi 的认证解析器自行解析并交换凭据。
 */
class PiAnthropic extends Anthropic {
	protected override _shouldResolveDefaultCredentials(): boolean {
		return false;
	}
}

const ANTHROPIC_MESSAGE_EVENTS: ReadonlySet<string> = new Set([
	"message_start",
	"message_delta",
	"message_stop",
	"content_block_start",
	"content_block_delta",
	"content_block_stop",
]);

async function* iterateSseMessages(
	body: ReadableStream<Uint8Array>,
	signal?: AbortSignal,
): AsyncGenerator<ServerSentEvent> {
	const reader = body.getReader();
	const sse = new SseDecoder();

	try {
		while (true) {
			if (signal?.aborted) {
				throw new Error("Request was aborted");
			}

			const { value, done } = await reader.read();
			if (done) {
				break;
			}

			yield* sse.push(value);
		}

		yield* sse.end();
	} finally {
		reader.releaseLock();
	}
}

async function* iterateAnthropicEvents(
	response: Response,
	signal?: AbortSignal,
): AsyncGenerator<RawMessageStreamEvent> {
	if (!response.body) {
		throw new Error("Attempted to iterate over an Anthropic response with no body");
	}

	let sawMessageStart = false;
	let sawMessageEnd = false;

	for await (const sse of iterateSseMessages(response.body, signal)) {
		if (sse.event === "error") {
			throw new Error(sse.data);
		}

		if (!ANTHROPIC_MESSAGE_EVENTS.has(sse.event ?? "")) {
			continue;
		}

		try {
			const event = parseJsonWithRepair<RawMessageStreamEvent>(sse.data);
			if (event.type === "message_start") {
				sawMessageStart = true;
			} else if (event.type === "message_stop") {
				sawMessageEnd = true;
			}
			yield event;
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			throw new Error(
				`Could not parse Anthropic SSE event ${sse.event}: ${message}; data=${sse.data}; raw=${sse.raw.join("\\n")}`,
			);
		}
	}

	if (sawMessageStart && !sawMessageEnd) {
		throw new Error("Anthropic stream ended before message_stop");
	}
}

/** 解析消息与内容块事件，逐步补全回复。只在流开始前尝试线程或严格工具模式的降级。 */
export const stream: StreamFunction<"anthropic-messages", AnthropicOptions> = (
	model: Model<"anthropic-messages">,
	context: TranscriptContext,
	options?: AnthropicOptions,
): AssistantMessageEventStream => {
	const stream = new AssistantMessageEventStream();
	const compat = getAnthropicCompat(model);
	const normalizedContext = resolveTranscript(context, compat.supportsMidConvoSystemMessages);

	(async () => {
		const output: AssistantMessage = {
			role: "assistant",
			content: [],
			api: model.api as Api,
			provider: model.provider,
			model: model.id,
			usage: {
				input: 0,
				output: 0,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 0,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
			stopReason: "pending",
			timestamp: Date.now(),
		};

		try {
			let client: Anthropic;
			let usageModel = model;
			let inputTransformations: BetaInputTransformation[] | undefined;
			const cacheRetention = resolveCacheRetention(options?.cacheRetention, options?.env);
			const cacheSessionId = cacheRetention === "none" ? undefined : options?.sessionId;
			// 允许使用线程的会话，不适用时为 undefined。端点拒绝线程后标记为 off，沿用重发成功时的测试请求头，
			// prepareThreadRequest() 只省略 thread。
			const threadSessionId = compat.supportsMessageThreads ? cacheSessionId : undefined;

			if (options?.client) {
				client = options.client;
			} else {
				const apiKey = options?.apiKey;
				assertRequestAuth(model.provider, apiKey, options?.headers);
				client = createClient(model, apiKey, options?.headers, options?.fetch, cacheSessionId, options?.identity);
			}
			const requestOptions = {
				...(options?.signal ? { signal: options.signal } : {}),
				...(options?.timeoutMs !== undefined ? { timeout: options.timeoutMs } : {}),
				maxRetries: 0,
			};
			const send = (body: ThreadedParams) =>
				retryProviderRequest(() => client.beta.messages.create(body, requestOptions).asResponse(), {
					maxRetries: options?.maxRetries,
					maxRetryDelayMs: options?.maxRetryDelayMs,
					signal: options?.signal,
					onErrorResponse: (errorResponse) => options?.onResponse?.(errorResponse, model),
				});
			let disablePreferredStrictTools = hasExceededStrictToolLimits(options?.sessionId);
			let response: Response;
			let params: MessageCreateParamsStreaming;
			// 生成该响应的线程请求，未发送 thread 时为 undefined。
			let thread: PreparedThreadRequest | undefined;
			for (;;) {
				options?.signal?.throwIfAborted();
				const built = buildParams(model, normalizedContext, options, {
					disablePreferredStrictTools,
					messageThreads: threadSessionId !== undefined,
				});
				if (built.providerThinkingLevel) output.providerThinkingLevel = built.providerThinkingLevel;
				params = built.params;
				const nextParams = await options?.onPayload?.(params, model);
				if (nextParams !== undefined) {
					params = { ...(nextParams as MessageCreateParamsStreaming), stream: true };
				}
				const prepared =
					threadSessionId !== undefined && options?.disableContinuation !== true
						? prepareThreadRequest(model, threadSessionId, params)
						: undefined;
				try {
					const sent = prepared
						? await sendThreadRequest(prepared, params, send, output, options?.signal)
						: { response: await send(params), thread: undefined };
					response = sent.response;
					thread = sent.thread;
					break;
				} catch (error) {
					// 只对已被拒绝的请求降级，流式响应开始后不再降级。
					if (
						options?.signal?.aborted ||
						disablePreferredStrictTools ||
						!built.hasPreferredStrictTools ||
						!(error instanceof Anthropic.APIError) ||
						error.status !== 400 ||
						error.type !== "invalid_request_error" ||
						!isStrictToolLimitErrorMessage(error.message)
					) {
						throw error;
					}
					disablePreferredStrictTools = true;
					markStrictToolLimitsExceeded(options?.sessionId);
					appendAssistantMessageDiagnostic(output, {
						type: "anthropic_strict_tools_fallback",
						timestamp: Date.now(),
						error: { message: error.message },
						details: { reason: "strict_tool_limits_exceeded" },
					});
				}
			}
			await options?.onResponse?.({ status: response.status, headers: headersToRecord(response.headers) }, model);
			stream.push({ type: "start", partial: output });

			// 按 Anthropic 内容块索引单独记录流状态，避免临时状态进入增量消息。
			const openBlocks = new Map<number, { contentIndex: number; arguments?: ToolCallArgumentsStream }>();
			const openBlock = (anthropicIndex: number) => {
				const open = openBlocks.get(anthropicIndex);
				return open === undefined ? undefined : { ...open, block: output.content[open.contentIndex]! };
			};

			for await (const event of iterateAnthropicEvents(response, options?.signal)) {
				await options?.onProviderStreamEvent?.(event, model);
				if (event.type === "message_start") {
					output.responseId = event.message.id;
					const transformations = event.message.input_transformations;
					if (Array.isArray(transformations)) inputTransformations = transformations;
					const responseModel = event.message.model;
					if (responseModel !== model.id) output.responseModel = responseModel;
					const fallbackCost =
						responseModel === model.id
							? undefined
							: model.compat?.allowedFallbackModels?.find(
									(fallback) => fallback.provider === model.provider && fallback.model === responseModel,
								)?.cost;
					usageModel = fallbackCost ? { ...model, id: responseModel, cost: fallbackCost } : model;
					// 从 message_start 记录初始用量，确保流提前中断时仍有输入 token 数。
					output.usage.input = event.message.usage.input_tokens || 0;
					output.usage.output = event.message.usage.output_tokens || 0;
					output.usage.cacheRead = event.message.usage.cache_read_input_tokens || 0;
					output.usage.cacheWrite = event.message.usage.cache_creation_input_tokens || 0;
					output.usage.cacheWrite1h = event.message.usage.cache_creation?.ephemeral_1h_input_tokens || 0;
					// Anthropic 不提供 total_tokens，按分项求和。
					output.usage.totalTokens =
						output.usage.input + output.usage.output + output.usage.cacheRead + output.usage.cacheWrite;
					calculateCost(usageModel, output.usage);
				} else if (event.type === "content_block_start") {
					if (event.content_block.type === "fallback") {
						if (output.content.length > 0) {
							throw new Error("Anthropic performed an unsupported mid-output model fallback");
						}
						continue;
					}
					if (event.content_block.type === "text") {
						output.content.push({ type: "text", text: event.content_block.text ?? "" });
						openBlocks.set(event.index, { contentIndex: output.content.length - 1 });
						stream.push({ type: "text_start", contentIndex: output.content.length - 1, partial: output });
					} else if (event.content_block.type === "thinking") {
						output.content.push({
							type: "thinking",
							thinking: event.content_block.thinking ?? "",
							thinkingSignature: event.content_block.signature ?? "",
						});
						openBlocks.set(event.index, { contentIndex: output.content.length - 1 });
						stream.push({ type: "thinking_start", contentIndex: output.content.length - 1, partial: output });
					} else if (event.content_block.type === "redacted_thinking") {
						output.content.push({
							type: "thinking",
							thinking: "[Reasoning redacted]",
							thinkingSignature: event.content_block.data,
							redacted: true,
						});
						openBlocks.set(event.index, { contentIndex: output.content.length - 1 });
						stream.push({ type: "thinking_start", contentIndex: output.content.length - 1, partial: output });
					} else if (event.content_block.type === "tool_use") {
						output.content.push({
							type: "toolCall",
							id: event.content_block.id,
							name: event.content_block.name,
							arguments: (event.content_block.input as Record<string, any>) ?? {},
						});
						openBlocks.set(event.index, {
							contentIndex: output.content.length - 1,
							arguments: new ToolCallArgumentsStream(),
						});
						stream.push({ type: "toolcall_start", contentIndex: output.content.length - 1, partial: output });
					}
				} else if (event.type === "content_block_delta") {
					const open = openBlock(event.index);
					if (event.delta.type === "text_delta") {
						if (open?.block.type === "text") {
							open.block.text += event.delta.text;
							stream.push({
								type: "text_delta",
								contentIndex: open.contentIndex,
								delta: event.delta.text,
								partial: output,
							});
						}
					} else if (event.delta.type === "thinking_delta") {
						if (open?.block.type === "thinking") {
							open.block.thinking += event.delta.thinking;
							stream.push({
								type: "thinking_delta",
								contentIndex: open.contentIndex,
								delta: event.delta.thinking,
								partial: output,
							});
						}
					} else if (event.delta.type === "input_json_delta") {
						if (open?.block.type === "toolCall" && open.arguments !== undefined) {
							open.block.arguments = open.arguments.append(event.delta.partial_json);
							stream.push({
								type: "toolcall_delta",
								contentIndex: open.contentIndex,
								delta: event.delta.partial_json,
								partial: output,
							});
						}
					} else if (event.delta.type === "signature_delta") {
						if (open?.block.type === "thinking") {
							open.block.thinkingSignature = open.block.thinkingSignature || "";
							open.block.thinkingSignature += event.delta.signature;
						}
					}
				} else if (event.type === "content_block_stop") {
					const open = openBlock(event.index);
					openBlocks.delete(event.index);
					if (open) {
						const { block, contentIndex: index } = open;
						if (block.type === "text") {
							stream.push({
								type: "text_end",
								contentIndex: index,
								content: block.text,
								partial: output,
							});
						} else if (block.type === "thinking") {
							stream.push({
								type: "thinking_end",
								contentIndex: index,
								content: block.thinking,
								partial: output,
							});
						} else if (block.type === "toolCall" && open.arguments !== undefined) {
							Object.assign(block, open.arguments.finish());
							stream.push({
								type: "toolcall_end",
								contentIndex: index,
								toolCall: block,
								partial: output,
							});
						}
					}
				} else if (event.type === "message_delta") {
					const transformations = event.input_transformations;
					if (Array.isArray(transformations)) inputTransformations = transformations;
					if (event.delta.stop_reason) {
						output.rawStopReason = event.delta.stop_reason;
						const stopReasonResult = mapStopReason(event.delta.stop_reason, event.delta.stop_details);
						output.stopReason = stopReasonResult.stopReason;
						if (stopReasonResult.errorMessage) {
							output.errorMessage = stopReasonResult.errorMessage;
						}
					}
					// 仅更新非空的用量字段。若代理省略 message_delta 中的 input_tokens，则保留 message_start 的值。
					if (event.usage) {
						if (event.usage.input_tokens != null) {
							output.usage.input = event.usage.input_tokens;
						}
						if (event.usage.output_tokens != null) {
							output.usage.output = event.usage.output_tokens;
						}
						if (event.usage.cache_read_input_tokens != null) {
							output.usage.cacheRead = event.usage.cache_read_input_tokens;
						}
						if (event.usage.cache_creation_input_tokens != null) {
							output.usage.cacheWrite = event.usage.cache_creation_input_tokens;
						}
						// SDK 只在 message_start 中声明按有效期拆分的用量，但 Vercel AI Gateway 也会在增量事件中返回。
						const cacheCreation = (
							event.usage as typeof event.usage & { cache_creation?: { ephemeral_1h_input_tokens?: number } }
						).cache_creation;
						if (cacheCreation?.ephemeral_1h_input_tokens != null) {
							output.usage.cacheWrite1h = cacheCreation.ephemeral_1h_input_tokens;
						}
						// Anthropic 的推理 token 已计入输出 token。
						const thinkingTokens = event.usage.output_tokens_details?.thinking_tokens;
						if (thinkingTokens != null) {
							output.usage.reasoning = thinkingTokens;
						}
					}
					// Anthropic 不提供 total_tokens，按分项求和。
					output.usage.totalTokens =
						output.usage.input + output.usage.output + output.usage.cacheRead + output.usage.cacheWrite;
					calculateCost(usageModel, output.usage);
					if (isOpenRouterModel(model) && event.usage) {
						// OpenRouter 在流式 message_delta 的用量中加入计费字段，
						// 但其 OpenAPI 描述和 Anthropic SDK 都未声明这些字段。
						applyOpenRouterReportedCost(
							output.usage,
							event.usage as typeof event.usage & OpenRouterUsageAccounting,
						);
					}
				}
			}

			if (options?.signal?.aborted) {
				throw new Error("Request was aborted");
			}

			if (output.stopReason === "pending") {
				throw new Error("Anthropic stream ended without a stop reason");
			}
			if (output.stopReason === "aborted" || output.stopReason === "error") {
				throw new Error(output.errorMessage || "An unknown error occurred");
			}
			if (thread) {
				recordThreadReply(model, thread, params, output, compat.allowEmptySignature);
			}
			if (inputTransformations && inputTransformations.length > 0) {
				appendAssistantMessageDiagnostic(output, {
					type: "anthropic_input_transformations",
					timestamp: Date.now(),
					details: {
						transformations: inputTransformations.map((transformation) => ({
							type: transformation.type ?? undefined,
							path: transformation.path ?? undefined,
							reason: transformation.reason ?? undefined,
						})),
					},
				});
			}

			stream.push({ type: "done", reason: output.stopReason, message: output });
			stream.end();
		} catch (error) {
			output.stopReason = options?.signal?.aborted ? "aborted" : "error";
			output.errorMessage = error instanceof Error ? withCauseDetail(error) : JSON.stringify(error);
			stream.push({ type: "error", reason: output.stopReason, error: output });
			stream.end();
		}
	})();

	return stream;
};

/**
 * 把 ThinkingLevel 映射到 Anthropic 自适应思考的推理强度。
 * 所有自适应 Claude 模型都支持 max，原生 xhigh 仅适用于 Opus 4.7、4.8、Sonnet 5 和 Fable 5。
 */
function mapThinkingLevelToEffort(
	model: Model<"anthropic-messages">,
	level: SimpleStreamOptions["reasoning"],
): AnthropicEffort {
	const mapped = level ? model.thinkingLevelMap?.[level] : undefined;
	if (typeof mapped === "string") return mapped as AnthropicEffort;

	switch (level) {
		case "minimal":
		case "low":
			return "low";
		case "medium":
			return "medium";
		case "high":
			return "high";
		default:
			return "high";
	}
}

export const streamSimple: StreamFunction<"anthropic-messages", SimpleStreamOptions> = (model, context, options) => {
	assertRequestAuth(model.provider, options?.apiKey, options?.headers);

	const base = {
		...buildBaseOptions(model, context, options, options?.apiKey),
		toolChoice: options?.toolChoice,
	} satisfies AnthropicOptions;
	if (!options?.reasoning) {
		return stream(model, context, {
			...base,
			thinkingEnabled: false,
		} satisfies AnthropicOptions);
	}

	// 自适应模型按推理强度控制，较早模型按 token 预算控制。
	if (model.compat?.forceAdaptiveThinking === true) {
		const effort = mapThinkingLevelToEffort(model, options.reasoning);
		return stream(model, context, {
			...base,
			thinkingEnabled: true,
			effort,
		} satisfies AnthropicOptions);
	}

	// undefined 表示调用方未指定输出上限，由辅助函数采用模型上限。转为 0 会让思考预算占满 max_tokens。
	const adjusted = adjustMaxTokensForThinking(
		base.maxTokens,
		model.maxTokens,
		options.reasoning,
		options.thinkingBudgets,
	);

	const maxTokens = clampMaxTokensToContext(model, context, adjusted.maxTokens);

	return stream(model, context, {
		...base,
		maxTokens,
		thinkingEnabled: true,
		thinkingBudgetTokens: Math.min(adjusted.thinkingBudget, Math.max(0, maxTokens - 1024)),
	} satisfies AnthropicOptions);
};

function createClient(
	model: Model<"anthropic-messages">,
	apiKey: string | undefined,
	optionsHeaders?: ProviderHeaders,
	fetch?: typeof globalThis.fetch,
	sessionId?: string,
	identity?: ClientIdentity,
): Anthropic {
	const compat = getAnthropicCompat(model);
	const sessionAffinityHeaders: ProviderHeaders = {};
	if (sessionId && compat.sendSessionAffinityHeaders) {
		const header = compat.sessionAffinityFormat === "openrouter" ? "x-session-id" : "x-session-affinity";
		sessionAffinityHeaders[header] = sessionId;
	}
	const defaultHeaders = mergeHeaders(
		getIdentityHeaders(model, identity),
		{
			accept: "application/json",
			"anthropic-dangerous-direct-browser-access": "true",
		},
		sessionAffinityHeaders,
		model.headers,
		optionsHeaders,
	);
	const client = new PiAnthropic({
		apiKey: apiKey ?? null,
		authToken: null,
		baseURL: model.baseUrl,
		dangerouslyAllowBrowser: true,
		fetch,
		defaultHeaders,
	});

	return client;
}

interface BetaFeatureFlags {
	/** 使用原生 `tool_addition` 和 `tool_removal` 块发送工具变更。 */
	nativeToolChanges: boolean;
	/** 本会话使用消息线程。 */
	messageThreads: boolean;
}

function getBetaFeatures(
	model: Model<"anthropic-messages">,
	context: TranscriptContext,
	options: AnthropicOptions | undefined,
	{ nativeToolChanges, messageThreads }: BetaFeatureFlags,
): NonNullable<MessageCreateParamsStreaming["betas"]> {
	let configuredFeatures: string | null | undefined;
	for (const headers of [model.headers, options?.headers]) {
		for (const [name, value] of Object.entries(headers ?? {})) {
			if (name.toLowerCase() === "anthropic-beta") configuredFeatures = value;
		}
	}
	if (configuredFeatures === null) return [];
	if (configuredFeatures !== undefined) {
		return [
			...new Set(
				configuredFeatures
					.split(",")
					.map((feature) => feature.trim())
					.filter((feature) => feature.length > 0),
			),
		];
	}

	const features: NonNullable<MessageCreateParamsStreaming["betas"]> = [];
	if (shouldUseFineGrainedToolStreamingBeta(model, context)) features.push(FINE_GRAINED_TOOL_STREAMING_BETA);
	if (
		model.reasoning &&
		options?.thinkingEnabled === true &&
		(options.interleavedThinking ?? true) &&
		model.compat?.forceAdaptiveThinking !== true
	) {
		features.push(INTERLEAVED_THINKING_BETA);
	}
	if (shouldUseServerSideFallbackBeta(model)) features.push(SERVER_SIDE_FALLBACK_BETA);
	if (model.compat?.supportsMidConvoEffort === true) {
		features.push(MID_CONVERSATION_OUTPUT_CONFIG_BETA, THINKING_BINDING_CONTROLS_BETA);
	}
	if (nativeToolChanges) features.push(INLINE_TOOLS_BETA);
	if (messageThreads) features.push(MESSAGE_THREADS_BETA);
	return [...new Set(features)];
}

interface BuildParamsFlags {
	/** Anthropic 在本次请求或本会话中拒绝严格模式后，以非严格模式发送 `strict: "prefer"` 的工具。 */
	disablePreferredStrictTools: boolean;
	/** 本会话使用消息线程，需发送线程测试请求头。 */
	messageThreads: boolean;
}

function buildParams(
	model: Model<"anthropic-messages">,
	context: TranscriptContext,
	options: AnthropicOptions | undefined,
	flags: BuildParamsFlags,
): {
	params: MessageCreateParamsStreaming;
	hasPreferredStrictTools: boolean;
	/** 将最后一个推理强度标记的值记录到回复中，供后续请求回放。 */
	providerThinkingLevel: AnthropicEffort | undefined;
} {
	const { cacheControl } = getCacheControl(model, options?.cacheRetention, options?.env);
	const compat = getAnthropicCompat(model);
	const initialSystemMessage = getInitialSystemMessage(context.messages);
	const initialSystemText = initialSystemMessage ? getSystemMessageText(initialSystemMessage) : "";
	const transformedMessages = transformMessages(context.messages, model, normalizeToolCallId);
	const conversationMessages = initialSystemMessage ? transformedMessages.slice(1) : transformedMessages;
	// 原生工具变更保持请求级工具列表不变。后续工具由 tool_addition 块提供完整定义，同名工具也可重新定义。
	// Anthropic 拒绝所有工具都延迟加载的列表，因此至少需要一个初始可用工具才能加入占位工具。否则发送当前工具列表。
	let hasPreferredStrictTools = false;
	const convertToolDefinitions = (tools: Tool[], toolCacheControl?: CacheControlEphemeral): BetaTool[] => {
		const definitions = convertTools(
			tools,
			compat.supportsEagerToolInputStreaming,
			compat.supportsStrictTools,
			toolCacheControl,
			flags.disablePreferredStrictTools,
		);
		if (
			definitions.some(
				(definition, index) => definition.strict === true && prefersJsonSchemaStrictSampling(tools[index]),
			)
		) {
			hasPreferredStrictTools = true;
		}
		return definitions;
	};
	const initialTools = initialSystemMessage?.toolsAdded ?? [];
	const nativeToolChanges =
		compat.supportsMidConvoSystemMessages && compat.supportsMidConvoToolChanges && initialTools.length > 0;
	const thinkingDisabled =
		model.reasoning && options?.thinkingEnabled === false && model.thinkingLevelMap?.off !== null;
	// 禁用思考后不能逐条消息修改推理强度，因此 off 不发送强度标记。
	const effortMessages = model.compat?.supportsMidConvoEffort === true && !thinkingDisabled;
	const converted = convertMessages(
		conversationMessages,
		cacheControl,
		compat.allowEmptySignature,
		effortMessages ? model.provider : undefined,
		nativeToolChanges ? convertToolDefinitions : undefined,
	);
	const activeEffort = options?.effort ?? "high";
	const betaFeatures = getBetaFeatures(model, context, options, {
		nativeToolChanges,
		messageThreads: flags.messageThreads,
	});
	const params: MessageCreateParamsStreaming = {
		model: model.id,
		messages: effortMessages ? insertThinkingLevelMessages(converted, activeEffort) : converted.messages,
		max_tokens: options?.maxTokens ?? model.maxTokens,
		stream: true,
		...(betaFeatures.length > 0 ? { betas: betaFeatures } : {}),
	};

	if (initialSystemText) {
		params.system = [
			{
				type: "text",
				text: sanitizeSurrogates(initialSystemText),
				...(cacheControl ? { cache_control: cacheControl } : {}),
			},
		];
	}

	// 扩展思考与 temperature 不兼容，Claude Opus 4.7 及后续版本也不支持该参数。
	if (
		options?.temperature !== undefined &&
		!options?.thinkingEnabled &&
		model.compat?.supportsMidConvoEffort !== true &&
		compat.supportsTemperature
	) {
		params.temperature = options.temperature;
	}

	const toolCacheControl = compat.supportsCacheControlOnTools ? cacheControl : undefined;
	if (nativeToolChanges) {
		// 初始工具保持启用，在最后一个工具上设置缓存断点，随后放置占位工具。
		// 之后保持列表不变，通过 tool_addition 提供工具定义，用 tool_removal 移除工具，保留缓存前缀。
		params.tools = [...convertToolDefinitions(initialTools, toolCacheControl), DEFERRED_TOOL_PLACEHOLDER];
	} else {
		const tools = getCurrentTools(context.messages);
		if (tools.length > 0) {
			params.tools = convertToolDefinitions(tools, toolCacheControl);
		}
	}

	if (thinkingDisabled) {
		// 省略推理强度，沿用模型默认值。禁用思考时 Anthropic 拒绝 block_binding。
		params.thinking = { type: "disabled" };
	} else if (effortMessages) {
		// 托管推理强度的模型使用自适应思考，前缀不匹配时可丢弃不匹配的内容，避免持续返回 400。
		params.thinking = {
			type: "adaptive",
			display: options?.thinkingDisplay ?? "summarized",
			block_binding: { prefix_mismatch_behavior: "drop_block" },
		};
		// 每条回复的推理强度由标记设定。顶层强度属于缓存前缀，必须固定。
		// 组织可能设置强度上限并拒绝含超限值的请求，因此顶层采用 low。
		params.output_config = { effort: "low" };
	} else if (model.reasoning && options?.thinkingEnabled) {
		// 默认 summarized，让 Opus 4.7 和 Mythos Preview 与早期 Claude 4 模型的默认行为一致。
		const display: AnthropicThinkingDisplay = options.thinkingDisplay ?? "summarized";
		if (model.compat?.forceAdaptiveThinking === true) {
			// 自适应思考由 Claude 自行决定何时思考、思考多少。
			params.thinking = { type: "adaptive", display };
			if (options.effort) {
				params.output_config = { effort: options.effort };
			}
		} else {
			// 旧模型按预算控制思考量。
			params.thinking = {
				type: "enabled",
				budget_tokens: options.thinkingBudgetTokens || 1024,
				display,
			};
		}
	}

	if (options?.metadata) {
		const userId = options.metadata.user_id;
		if (typeof userId === "string") {
			params.metadata = { user_id: userId };
		}
	}

	if (options?.toolChoice) {
		if (typeof options.toolChoice === "string") {
			params.tool_choice = { type: options.toolChoice };
		} else {
			params.tool_choice = options.toolChoice;
		}
	}

	const allowedFallbackModels = model.compat?.allowedFallbackModels;
	if (allowedFallbackModels && allowedFallbackModels.length > 0) {
		params.fallbacks = allowedFallbackModels.map((fallback) => ({ model: fallback.model }));
	}

	return { params, hasPreferredStrictTools, providerThinkingLevel: effortMessages ? activeEffort : undefined };
}

// 规范化工具调用 ID，使其符合 Anthropic 的格式和长度要求。
function normalizeToolCallId(id: string): string {
	return id.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64);
}

function convertToolResult(msg: ToolResultMessage, content = msg.content): ContentBlockParam {
	return {
		type: "tool_result",
		tool_use_id: msg.toolCallId,
		content: convertContentBlocks(content),
		is_error: msg.isError,
	};
}

interface ConvertedAnthropicMessages {
	messages: MessageParam[];
	assistantLevels: Map<number, AnthropicEffort>;
}

function convertMessages(
	transformedMessages: Message[],
	cacheControl?: CacheControlEphemeral,
	allowEmptySignature = false,
	managedProvider?: string,
	/** 转换原生 `tool_addition` 块中的工具定义。未启用原生工具变更时为 undefined。 */
	convertToolDefinitions?: (tools: Tool[]) => BetaTool[],
): ConvertedAnthropicMessages {
	const params: MessageParam[] = [];
	const assistantLevels = new Map<number, AnthropicEffort>();
	// 暂存后续系统消息，紧挨下一条实际发出的助手消息之前插入，或放在会话记录末尾。没有内容块的助手消息会被跳过，
	// 暂存能避免更新落到用户消息之前（#11091）。
	// Anthropic 要求 tool_result 紧随 tool_use，中间插入系统消息会被拒绝。这里采用与托管推理强度系统消息相同的插入位置。
	// 因此会话记录中位于用户消息之前的更新，实际发送时可能排在该消息之后。
	const pendingSystemMessages: MessageParam[] = [];
	const flushPendingSystemMessages = (): void => {
		params.push(...pendingSystemMessages);
		pendingSystemMessages.length = 0;
	};

	for (let i = 0; i < transformedMessages.length; i++) {
		const msg = transformedMessages[i];

		if (msg.role === "system") {
			// 只有原生支持后续系统消息的模型才会到达这里。其他模型在转换前就已将系统消息合并至开头。
			const text = renderSystemMessageUpdate(msg);
			const blocks: ContentBlockParam[] = [];
			if (text.length > 0) blocks.push({ type: "text", text: sanitizeSurrogates(text) });
			if (convertToolDefinitions) {
				const added = msg.toolsAdded ?? [];
				const redefined = new Set(added.map((tool) => tool.name));
				for (const tool of msg.toolsRemoved ?? []) {
					// 同名新定义直接覆盖旧定义，无需先移除。
					if (redefined.has(tool.name)) continue;
					blocks.push({
						type: "tool_removal",
						tool: {
							type: "tool_reference",
							name: tool.name,
						},
					});
				}
				for (const definition of convertToolDefinitions(added)) {
					blocks.push({ type: "tool_addition", tool: { type: "tool_definition", definition } });
				}
			}
			if (blocks.length > 0) pendingSystemMessages.push({ role: "system", content: blocks });
		} else if (msg.role === "user") {
			if (typeof msg.content === "string") {
				if (msg.content.trim().length > 0) {
					params.push({
						role: "user",
						content: sanitizeSurrogates(msg.content),
					});
				}
			} else {
				const blocks: ContentBlockParam[] = msg.content.map((item) => {
					if (item.type === "text") {
						return {
							type: "text",
							text: sanitizeSurrogates(item.text),
						};
					} else {
						return convertImageBlock(item);
					}
				});
				const filteredBlocks = blocks.filter((b) => {
					if (b.type === "text") {
						return b.text.trim().length > 0;
					}
					return true;
				});
				if (filteredBlocks.length === 0) continue;
				params.push({
					role: "user",
					content: filteredBlocks,
				});
			}
		} else if (msg.role === "assistant") {
			const blocks: ContentBlockParam[] = [];

			for (const block of msg.content) {
				if (block.type === "text") {
					if (block.text.trim().length === 0) continue;
					blocks.push({
						type: "text",
						text: sanitizeSurrogates(block.text),
					});
				} else if (block.type === "thinking") {
					// 已脱敏的思考内容作为 redacted_thinking 原样传回。
					if (block.redacted) {
						blocks.push({
							type: "redacted_thinking",
							data: block.thinkingSignature!,
						});
						continue;
					}
					const thinkingSignature = block.thinkingSignature;
					const hasThinkingSignature = !!thinkingSignature && thinkingSignature.trim().length > 0;
					if (block.thinking.trim().length === 0 && !hasThinkingSignature) continue;
					// 缺少思考签名或签名为空时（如流中断），对 Anthropic 转为纯文本。部分兼容提供商会收发空签名，对已标注的模型保留原块。
					if (!hasThinkingSignature) {
						blocks.push(
							allowEmptySignature
								? {
										type: "thinking",
										thinking: sanitizeSurrogates(block.thinking),
										signature: "",
									}
								: {
										type: "text",
										text: sanitizeSurrogates(block.thinking),
									},
						);
					} else {
						blocks.push({
							type: "thinking",
							thinking: sanitizeSurrogates(block.thinking),
							signature: thinkingSignature,
						});
					}
				} else if (block.type === "toolCall") {
					blocks.push({
						type: "tool_use",
						id: block.id,
						name: block.name,
						input: block.arguments ?? {},
					});
				}
			}
			if (blocks.length === 0) continue;
			flushPendingSystemMessages();
			const messageIndex = params.length;
			params.push({
				role: "assistant",
				content: blocks,
			});
			if (
				managedProvider !== undefined &&
				msg.api === "anthropic-messages" &&
				msg.provider === managedProvider &&
				isAnthropicEffort(msg.providerThinkingLevel)
			) {
				assistantLevels.set(messageIndex, msg.providerThinkingLevel);
			}
		} else if (msg.role === "toolResult") {
			// 收集连续的所有 toolResult 消息，以兼容 z.ai 的 Anthropic 端点。
			const toolResults: ContentBlockParam[] = [];
			// Anthropic 要求错误工具结果仅含文本，且本轮所有工具结果必须位于用户消息开头。因此将错误结果中的图片置于所有结果之后（#10794）。
			const errorImages: ContentBlockParam[] = [];
			let j = i;
			while (j < transformedMessages.length && transformedMessages[j].role === "toolResult") {
				const toolMsg = transformedMessages[j] as ToolResultMessage;
				const split = splitErrorToolResultImages(toolMsg);
				toolResults.push(convertToolResult(toolMsg, split?.content));
				if (split) {
					errorImages.push({ type: "text", text: split.caption }, ...split.images.map(convertImageBlock));
				}
				j++;
			}

			// 跳过已处理的消息。
			i = j - 1;

			params.push({
				role: "user",
				content: [...toolResults, ...errorImages],
			});
		}
	}

	flushPendingSystemMessages();

	// 在最后一条用户或系统消息上添加 cache_control，缓存对话历史。
	if (cacheControl && params.length > 0) {
		const lastMessage = params[params.length - 1];
		if (lastMessage.role === "user" || lastMessage.role === "system") {
			if (Array.isArray(lastMessage.content)) {
				const lastBlock = lastMessage.content[lastMessage.content.length - 1];
				if (
					lastBlock &&
					(lastBlock.type === "text" ||
						lastBlock.type === "image" ||
						lastBlock.type === "tool_result" ||
						lastBlock.type === "tool_addition" ||
						lastBlock.type === "tool_removal")
				) {
					(lastBlock as any).cache_control = cacheControl;
				}
			} else if (typeof lastMessage.content === "string") {
				lastMessage.content = [
					{
						type: "text",
						text: lastMessage.content,
						cache_control: cacheControl,
					},
				] as any;
			}
		}
	}

	return { messages: params, assistantLevels };
}

function isAnthropicEffort(value: unknown): value is AnthropicEffort {
	return value === "low" || value === "medium" || value === "high" || value === "xhigh" || value === "max";
}

function insertThinkingLevelMessages(
	converted: ConvertedAnthropicMessages,
	activeEffort: AnthropicEffort,
): MessageParam[] {
	const messages: MessageParam[] = [];
	for (let index = 0; index < converted.messages.length; index++) {
		const historicalEffort = converted.assistantLevels.get(index);
		if (historicalEffort !== undefined) {
			messages.push({ role: "system", content: [], output_config: { effort: historicalEffort } });
		}
		messages.push(converted.messages[index]);
	}
	messages.push({ role: "system", content: [], output_config: { effort: activeEffort } });
	return messages;
}

function shouldUseFineGrainedToolStreamingBeta(
	model: Model<"anthropic-messages">,
	context: TranscriptContext,
): boolean {
	return getCurrentTools(context.messages).length > 0 && !getAnthropicCompat(model).supportsEagerToolInputStreaming;
}

// Anthropic 严格工具模式遇到这些关键字时会拒绝整个请求并返回 400。
// https://platform.claude.com/docs/en/build-with-claude/structured-outputs#json-schema-limitations
const ANTHROPIC_STRICT_UNSUPPORTED_KEYWORDS = new Set([
	"minimum",
	"maximum",
	"exclusiveMinimum",
	"exclusiveMaximum",
	"multipleOf",
	"maxItems",
	"uniqueItems",
	"minContains",
	"maxContains",
	"minProperties",
	"maxProperties",
]);
const ANTHROPIC_STRICT_STRING_FORMATS = new Set([
	"date-time",
	"time",
	"date",
	"duration",
	"email",
	"hostname",
	"uri",
	"ipv4",
	"ipv6",
	"uuid",
]);

const isAnthropicStrictUnsupportedKeyword: UnsupportedStrictSchemaKeywordCheck = (key, value) => {
	if (ANTHROPIC_STRICT_UNSUPPORTED_KEYWORDS.has(key)) return true;
	if (key === "minItems") return value !== 0 && value !== 1;
	if (key === "format") return typeof value !== "string" || !ANTHROPIC_STRICT_STRING_FORMATS.has(value);
	return false;
};

function convertTools(
	tools: Tool[],
	supportsEagerToolInputStreaming: boolean,
	supportsStrictTools: boolean,
	cacheControl?: CacheControlEphemeral,
	disablePreferredStrictTools = false,
): BetaTool[] {
	if (!tools) return [];

	return tools.map((tool, index) => {
		const strict =
			disablePreferredStrictTools && prefersJsonSchemaStrictSampling(tool)
				? undefined
				: resolveJsonSchemaStrictSampling(tool, supportsStrictTools, isAnthropicStrictUnsupportedKeyword);
		const parameters = getJsonSchemaToolParameters(tool, strict);
		const schema = parameters as {
			properties?: unknown;
			required?: string[];
			additionalProperties?: unknown;
			$schema?: string;
			$defs?: unknown;
			definitions?: unknown;
		};
		// 保留模式方言声明，以正确解释嵌套关键字（如 Draft 7 元组的 items）。
		// 保留属性 $ref 所需的共享定义及处理额外参数的 additionalProperties。
		// 省略其余根关键字，Anthropic 遇到根级 anyOf、oneOf 或 allOf 会返回 400。
		const legacyInputSchema = {
			type: "object" as const,
			properties: schema.properties ?? {},
			required: schema.required ?? [],
			...(schema.additionalProperties === undefined ? {} : { additionalProperties: schema.additionalProperties }),
			...(schema.$schema === undefined ? {} : { $schema: schema.$schema }),
			...(schema.$defs === undefined ? {} : { $defs: schema.$defs }),
			...(schema.definitions === undefined ? {} : { definitions: schema.definitions }),
		};
		const inputSchema =
			strict === true
				? {
						...(parameters as Record<string, unknown>),
						...legacyInputSchema,
					}
				: legacyInputSchema;

		return {
			name: tool.name,
			description: tool.description,
			...(supportsEagerToolInputStreaming ? { eager_input_streaming: true } : {}),
			...(strict === true ? { strict: true } : {}),
			input_schema: inputSchema,
			...(cacheControl && index === tools.length - 1 ? { cache_control: cacheControl } : {}),
		};
	});
}

function mapStopReason(
	reason: BetaStopReason | string,
	stopDetails?: RefusalStopDetails | null,
): { stopReason: StopReason; errorMessage?: string } {
	switch (reason) {
		case "end_turn":
			return { stopReason: "stop" };
		case "max_tokens":
			return { stopReason: "length" };
		case "tool_use":
			return { stopReason: "toolUse" };
		case "refusal":
			return {
				stopReason: "error",
				errorMessage: stopDetails?.explanation || `The model refused to complete the request`,
			};
		case "pause_turn": // 按正常停止处理，允许再次提交。
			return { stopReason: "stop" };
		case "stop_sequence":
			return { stopReason: "stop" }; // 请求未指定停止序列，正常情况下不会进入此分支。
		case "sensitive": // 内容被安全过滤器标记，SDK 类型尚未收录该值。
			return { stopReason: "error", errorMessage: "Provider stopped with: sensitive" };
		default:
			// 兼容 API 后续新增的停止原因。
			throw new Error(`Unhandled stop reason: ${reason}`);
	}
}
