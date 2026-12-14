// 模型层的公共类型约定，覆盖请求选项、会话消息、流式事件和用量，供智能体与各提供商共享。

import type { TelemetrySpan } from "@earendil-works/pi-telemetry";
import type { AnthropicOptions } from "./api/anthropic-messages.ts";
import type { OpenAICompletionsOptions } from "./api/openai-completions.ts";
import type { OpenAIResponsesOptions } from "./api/openai-responses.ts";
import type {
	AnthropicMessagesCompat,
	OpenAICompletionsCompat,
	OpenAIResponsesCompat,
} from "./providers/compat-schema.ts";
import type {
	CacheRetention,
	ModelCost,
	ModelInputLimits,
	ModelInputModality,
	ModelPromptCache,
	ModelThinkingLevel,
	ThinkingLevel,
	ThinkingLevelMap,
} from "./providers/model-schema.ts";
import type { AssistantMessageDiagnostic } from "./utils/diagnostics.ts";
import type { AssistantMessageEventStream } from "./utils/event-stream.ts";
import type { ClientIdentity } from "./utils/identity.ts";

export type {
	AnthropicAllowedFallbackModel,
	AnthropicMessagesCompat,
	ChatTemplateKwargValue,
	OpenAICompletionsCompat,
	OpenAIResponsesCompat,
	OpenRouterRouting,
	SessionAffinityFormat,
	ThinkingTokenBudgetField,
	VercelGatewayRouting,
} from "./providers/compat-schema.ts";
export type {
	CacheRetention,
	ModelCost,
	ModelCostRates,
	ModelCostTier,
	ModelImageInputLimits,
	ModelImageResizeOptions,
	ModelInputLimits,
	ModelInputModality,
	ModelPromptCache,
	ModelThinkingLevel,
	ThinkingLevel,
	ThinkingLevelMap,
} from "./providers/model-schema.ts";
export type { AssistantMessageEventStream } from "./utils/event-stream.ts";

export const CHAT_APIS = ["openai-completions", "openai-responses", "anthropic-messages"] as const;
export type KnownApi = (typeof CHAT_APIS)[number];

export function isChatApi(api: unknown): api is KnownApi {
	return CHAT_APIS.some((name) => name === api);
}
export type Api = KnownApi | (string & {});
export type KnownProvider = "anthropic" | "openai" | "deepseek";
export type ProviderId = KnownProvider | string;

export type ToolChoice = "auto" | "none";
export type SamplingParams = Record<string, unknown>;
export type SamplingParamsByThinkingLevel = Partial<Record<ModelThinkingLevel, SamplingParams>>;
/** 各思考级别的 token 预算，仅适用于按 token 控制思考的提供商。 */
export interface ThinkingBudgets {
	minimal?: number;
	low?: number;
	medium?: number;
	high?: number;
}

// 各提供商共享的基础选项。
export type Transport = "sse" | "websocket" | "websocket-cached" | "auto";

/** 仅对当前提供商生效的环境变量覆盖值，优先于 process.env。 */
export type ProviderEnv = Record<string, string>;
export type ProviderHeaders = Record<string, string | null>;
export type FetchFunction = typeof globalThis.fetch;

export interface ProviderResponse {
	status: number;
	headers: Record<string, string>;
}

/** 提供商请求共用的认证、HTTP 传输和生命周期回调。 */
export interface ProviderRequestOptions<TModel = Model<Api>> {
	signal?: AbortSignal;
	/** 显式指定本次逻辑请求产生的遥测数据所属的父跨度。 */
	telemetry?: TelemetrySpan;
	apiKey?: string;
	/**
	 * 可为提供商 HTTP 请求指定 fetch 实现，默认使用 `globalThis.fetch`。不支持注入的适配器可能拒绝该选项，
	 * WebSocket 传输不受影响。
	 */
	fetch?: FetchFunction;
	/** 提供商专属的环境变量值。在区域设置、端点占位符和代理变量等配置中优先于 process.env。 */
	env?: ProviderEnv;
	/** 发送前检查或替换请求体的可选回调，返回 undefined 表示保持原样。 */
	onPayload?: (payload: unknown, model: TModel) => unknown | undefined | Promise<unknown | undefined>;
	/**
	 * 每次收到 HTTP 响应后调用，包括错误响应和重试响应。
	 * 覆盖范围取决于提供商和传输方式，部分实现仅报告部分响应或提供空响应头。
	 */
	onResponse?: (response: ProviderResponse, model: TModel) => void | Promise<void>;
	/**
	 * API 请求的自定义 HTTP 请求头，按名称覆盖提供商默认值，null 表示屏蔽同名默认头。
	 * AWS Bedrock 通过 Smithy 的 `build` 阶段中间件注入这些请求头，使其参与 SigV4 签名。
	 * 为保证 SigV4 或 Bearer 认证正常，
	 * 会静默忽略 `x-amz-*`、`authorization` 和 `host` 等保留头。
	 */
	headers?: ProviderHeaders;
	/**
	 * 通过 `User-Agent` 和提供商归属请求头标识调用应用。未指定的字段使用 pi-ai 默认值，
	 * 即详细的 `User-Agent` 和空归属信息。
	 */
	identity?: ClientIdentity;
	/** HTTP 请求超时时间，单位为毫秒，仅对支持的提供商或 SDK 生效。OpenAI 和 Anthropic SDK 默认均为 10 分钟。 */
	timeoutMs?: number;
	/** 支持客户端重试的提供商或 SDK 允许的最大重试次数。OpenAI 和 Anthropic SDK 均默认重试 2 次。 */
	maxRetries?: number;
	/**
	 * 服务端要求重试时允许等待的最长毫秒数。超过上限则立即报错，并在错误中包含服务端要求的等待时间，供上层重试逻辑处理和展示。
	 * 默认 60000（60 秒），设为 0 可取消限制。
	 */
	maxRetryDelayMs?: number;
}

export interface StreamOptions extends ProviderRequestOptions<Model<Api>> {
	/**
	 * 每次收到 HTTP 响应后调用，包括错误和重试响应。成功响应在读取正文前报告。
	 * 覆盖范围取决于提供商和传输方式，部分实现仅报告部分响应或提供空响应头。
	 */
	onResponse?: (response: ProviderResponse, model: Model<Api>) => void | Promise<void>;
	/** 可选的事件观察器，在 Pi 规范化之前接收已解析的提供商流事件。事件数据归适配器所有，只可读取。未明确支持的适配器不会调用它。 */
	onProviderStreamEvent?: (data: unknown, model: Model<Api>) => void | Promise<void>;
	temperature?: number;
	/**
	 * 在具名请求字段之后原样合并采样参数，逐键覆盖同名字段及 `Model.samplingParams`。
	 * 用于向 llama.cpp、vLLM、SGLang 等兼容服务传递 Pi 未内置的 `top_p`、`top_k`、`min_p`、`repetition_penalty` 等参数。
	 * 仅对兼容 OpenAI 的 Completions、Responses 和 Azure Responses 适配器生效，其他 API 忽略此项。
	 */
	samplingParams?: SamplingParams;
	maxTokens?: number;
	/** 首选传输方式，仅支持多种传输方式且实现此选项的提供商使用。 */
	transport?: Transport;
	/** 提示词缓存保留偏好，默认为 short，由提供商映射为其支持的值。 */
	cacheRetention?: CacheRetention;
	/** 可选的会话标识，提供商可据此启用提示词缓存、请求路由等会话功能，不支持时忽略。 */
	sessionId?: string;
	/**
	 * 本次请求不使用也不记录服务端续接状态（如 Anthropic 消息线程）。
	 * 用于缓存预热等回放请求，避免覆盖真实对话的状态。不保存续接状态的提供商忽略此项。
	 */
	disableContinuation?: boolean;
	/** WebSocket 连接超时时间，单位为毫秒。仅覆盖建连和握手，连接后的流空闲超时使用 timeoutMs。 */
	websocketConnectTimeoutMs?: number;
	/** 随请求发送的可选元数据。提供商只提取能识别的字段，例如 Anthropic 使用 `user_id` 跟踪滥用行为并限流。 */
	metadata?: Record<string, unknown>;
}

export type ProviderStreamOptions = StreamOptions & Record<string, unknown>;

export interface DeferredFetchOptions extends ProviderRequestOptions<Model<Api>> {
	/** 提供商长轮询的最长毫秒数。默认 0，只查询一次状态。 */
	wait?: number;
}

/** 尽力取消延迟响应时使用的请求选项。 */
export type DeferredCancelOptions = ProviderRequestOptions<Model<Api>>;

/** 已知 API 到专用流选项类型的映射。仅导入实现模块的类型，编译时会擦除，不影响打包时消除未使用的代码。 */
export interface ApiOptionsMap {
	"anthropic-messages": AnthropicOptions;
	"openai-completions": OpenAICompletionsOptions;
	"openai-responses": OpenAIResponsesOptions;
}

/** API 的完整流选项。已知 API 使用各自专用类型，自定义 API 字符串回退到通用结构。 */
export type ApiStreamOptions<TApi extends Api> = TApi extends keyof ApiOptionsMap
	? ApiOptionsMap[TApi]
	: StreamOptions & Record<string, unknown>;

/**
 * API 实现模块共用的流接口。`src/api/` 下的实现导出 `stream` 和 `streamSimple`，部分还支持延迟响应方法。
 * 按需加载包装器 `lazyApi()` 和提供商工厂将其作为值传递。此处采用通用派发结构，
 * 具体选项类型由实现模块及 `Provider.stream()` 的 `ApiStreamOptions` 定义。
 */
export interface ProviderStreams {
	stream(model: Model<Api>, context: TranscriptContext, options?: StreamOptions): AssistantMessageEventStream;
	streamSimple(
		model: Model<Api>,
		context: TranscriptContext,
		options?: SimpleStreamOptions,
	): AssistantMessageEventStream;
	fetchDeferred?(
		model: Model<Api>,
		handle: DeferredHandle,
		options?: DeferredFetchOptions,
	): AssistantMessageEventStream;
	cancelDeferred?(model: Model<Api>, handle: DeferredHandle, options?: DeferredCancelOptions): Promise<void>;
}

// 传给 streamSimple() 和 completeSimple() 的统一选项，包含推理配置。
export interface SimpleStreamOptions extends StreamOptions {
	/** 简化请求中与提供商无关的工具选择方式。省略时沿用各提供商的行为。 */
	toolChoice?: ToolChoice;
	reasoning?: ThinkingLevel;
	/** 请求支持异步处理的提供商返回可持久化的句柄，并在后台继续请求。 */
	deferred?: boolean | { window?: "15m" | "1h" | "24h" };
	/** 各思考级别的自定义 token 预算，仅适用于按 token 控制思考的提供商。 */
	thinkingBudgets?: ThinkingBudgets;
}

// 带类型化选项的通用 StreamFunction，调用约定如下。
// - 接收规范化的会话记录。系统提示词和工具放在首条系统消息中，上下文对象不再单独携带。
// - 必须返回 AssistantMessageEventStream。
// - 缺少请求认证时，直接调用 streamSimple() 可能同步抛错。返回流之后，请求、模型或运行时的失败均通过流报告。
// - 异常结束时必须通过流协议发出含 errorMessage 的 AssistantMessage，stopReason 为 error 或 aborted。
export type StreamFunction<TApi extends Api = Api, TOptions extends StreamOptions = StreamOptions> = (
	model: Model<TApi>,
	context: TranscriptContext,
	options?: TOptions,
) => AssistantMessageEventStream;

export interface TextSignatureV1 {
	v: 1;
	id: string;
	phase?: "commentary" | "final_answer";
}

export interface TextContent {
	type: "text";
	text: string;
	textSignature?: string; // 例如 OpenAI Responses 的消息元数据（旧版 ID 字符串或 TextSignatureV1 JSON）。
}

export interface ThinkingContent {
	type: "thinking";
	thinking: string;
	thinkingSignature?: string; // 提供商专用的不透明或已序列化的推理回放数据。
	/** 为 true 表示思考内容已被安全过滤器隐去。加密数据原样存入 `thinkingSignature`，供后续轮次传回 API。 */
	redacted?: boolean;
}

export interface ImageContent {
	type: "image";
	data: string; // 经 Base64 编码的图片数据。
	mimeType: string; // 如 image/jpeg、image/png。
}

export interface ToolCall {
	type: "toolCall";
	id: string;
	name: string;
	arguments: JsonObject;
	thoughtSignature?: string; // Google 专用的不透明签名，用于复用思考上下文。
	/** OpenAI Responses 调用动态加载的工具或命名空间工具时所用的命名空间。 */
	namespace?: string;
	/**
	 * 模型返回的完整参数文本不是合法 JSON 对象时设置，此时 `arguments` 为 `{}`。
	 * 该字段包含问题说明和模型原文，工具参数校验据此报错。
	 */
	argumentsError?: string;
}

export interface Usage {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	/** `cacheWrite` 中保留 1 小时的部分，仅 Anthropic 提供此项细分。 */
	cacheWrite1h?: number;
	/**
	 * 提供商报告的推理或思考 token 数，已包含在 `output` 中，不应重复累加。
	 * 提供明细时为数字（可为 0），未提供时为 undefined。
	 */
	reasoning?: number;
	totalTokens: number;
	cost: {
		/** 按目录价格计算的输入费用。 */
		input: number;
		/** 按目录价格计算的输出费用。 */
		output: number;
		/** 按目录价格计算的缓存读取费用。 */
		cacheRead: number;
		/** 按目录价格计算的缓存写入费用。 */
		cacheWrite: number;
		/** 优先使用提供商报告的实际费用，缺失时按目录估算。 */
		total: number;
		/** 为 true 表示 `total` 是提供商报告的实际费用。为 false 或省略时表示按目录估算。 */
		totalFromProvider?: boolean;
	};
}

export type StopReason = "pending" | "stop" | "length" | "toolUse" | "error" | "aborted" | "deferred";

export type JsonValue = null | boolean | number | string | readonly JsonValue[] | JsonObject;
export type JsonObject = { [key: string]: JsonValue };

type IsAny<T> = 0 extends 1 & T ? true : false;
type IsExactlyJsonValue<T> = [T] extends [JsonValue] ? ([JsonValue] extends [T] ? true : false) : false;
type IsJsonProperty<T> = IsAny<T> extends true
	? false
	: unknown extends T
		? false
		: [Exclude<T, undefined>] extends [never]
			? true
			: IsJsonCompatible<Exclude<T, undefined>>;
type InvalidJsonKeys<T extends object> = {
	[TKey in keyof T]-?: TKey extends string | number ? (IsJsonProperty<T[TKey]> extends true ? never : TKey) : TKey;
}[keyof T];
type IsJsonCompatible<T> = IsAny<T> extends true
	? false
	: unknown extends T
		? false
		: IsExactlyJsonValue<T> extends true
			? true
			: T extends null | boolean | number | string
				? true
				: T extends undefined
					? false
					: T extends readonly (infer TItem)[]
						? IsJsonCompatible<TItem>
						: T extends (...args: never[]) => unknown
							? false
							: T extends object
								? [InvalidJsonKeys<T>] extends [never]
									? true
									: false
								: false;

/** 内存中类型化值对应的 JSON 表示，保留对象可选属性的可选性。 */
export type JsonRepresentation<T> = IsAny<T> extends true
	? JsonValue
	: unknown extends T
		? JsonValue
		: [T] extends [JsonValue]
			? T
			: T extends readonly unknown[]
				? { [TKey in keyof T]: JsonRepresentation<Exclude<T[TKey], undefined>> }
				: T extends object
					? { [TKey in keyof T]: JsonRepresentation<Exclude<T[TKey], undefined>> }
					: never;

export interface DeferredHandle {
	provider: string;
	modelId: string;
	api: string;
	/** 提供商返回的标识，如响应 ID，或批次 ID 与行 ID 的组合。 */
	id: string;
	expiresAt?: number;
	pollAfterMs?: number;
	/** 重建最终助手消息所需的提供商转换数据。 */
	data?: JsonValue;
}

/**
 * 会话记录中某一时点的系统指令和工具声明。
 * 首条系统消息定义初始提示词。后续消息用 `content` 追加指令，用 `sections` 替换或移除具名段落，
 * 用 `toolsAdded` 和 `toolsRemoved` 调整工具集。
 * 依序回放所有系统消息可得当前提示词和工具。允许对话中途发送系统消息的提供商按原位置发送，其他提供商据回放结果重建首条系统消息。
 */
export interface SystemMessage {
	role: "system";
	/** 指令文本。首条消息提供基础提示词，后续消息追加指令。 */
	content: string | TextContent[];
	/**
	 * 在 `content` 后按顺序原样渲染的具名段落。首条消息声明段落，后续消息按名称替换，设为 `null` 则移除。
	 * 各段落用标签或标题明确边界，让模型能把更新与原段落对应起来。避免整数形式的名称，JSON 对象会重新排序这些键。
	 */
	sections?: Record<string, string | null>;
	/** 从此处起可用的工具的完整定义。 */
	toolsAdded?: Tool[];
	/** 从此处起不再可用的工具。 */
	toolsRemoved?: ToolReference[];
	timestamp: number; // Unix 时间戳，单位为毫秒。
}

export interface UserMessage {
	role: "user";
	content: string | (TextContent | ImageContent)[];
	timestamp: number; // Unix 时间戳，单位为毫秒。
}

export interface AssistantMessage {
	role: "assistant";
	content: (TextContent | ThinkingContent | ToolCall)[];
	api: Api;
	provider: ProviderId;
	model: string;
	responseModel?: string; // 提供商返回的实际模型，可能与请求的 model 相同。
	responseId?: string; // 上游 API 返回的提供商专属响应或消息标识。
	/** 此回复实际采用的提供商原生推理强度。旧回复和未托管的回复不含此字段。 */
	providerThinkingLevel?: string;
	/** 智能体循环为此回复请求的 Pi 思考级别。循环外和旧版回复不含此字段。 */
	thinkingLevel?: ModelThinkingLevel;
	diagnostics?: AssistantMessageDiagnostic[]; // 经过脱敏的提供商和运行时故障及恢复诊断信息。
	usage: Usage;
	stopReason: StopReason;
	deferred?: DeferredHandle;
	errorMessage?: string;
	rawStopReason?: string;
	/** 提供商是否指示模型明确结束了当前轮次。仅用于调试，暂不影响智能体控制流程。 */
	endTurn?: boolean;
	/** 请求开始时的 Unix 毫秒时间戳。 */
	timestamp: number;
	/**
	 * 从 `timestamp` 到响应结束的毫秒数，使用单调时钟测量。
	 * `AssistantMessageEventStream` 仅为观察到起点的响应在最终消息上设置此值。旧消息及稍后获取的延迟结果没有此值。
	 */
	durationMs?: number;
}

/** 工具执行期间发起的其他工具调用，如 CodeMode 脚本中的调用。 */
export interface NestedToolCallRecord {
	id: string;
	name: string;
	/** 参数超出大小限制时省略，实际大小记录在 `argumentsBytes` 中。 */
	arguments?: JsonObject;
	/** 省略 `arguments` 时，记录参数以 JSON 序列化后的 UTF-8 字节数。 */
	argumentsBytes?: number;
	/** `unfinished` 表示调用方工具结束时，此调用仍在运行。 */
	status: "ok" | "error" | "unfinished";
	durationMs?: number;
	/** 截断后的错误文本。 */
	error?: string;
}

/** 限量保存工具发起的嵌套调用，省略调用结果。 */
export interface NestedToolCalls {
	calls: NestedToolCallRecord[];
	/** 有调用被丢弃、参数被省略或调用尚未结束时为 false。 */
	complete: boolean;
}

export type ToolResultMessage<TDetails = JsonValue> = IsJsonCompatible<TDetails> extends true
	? {
			role: "toolResult";
			toolCallId: string;
			toolName: string;
			content: (TextContent | ImageContent)[]; // 支持文本和图片。
			details?: JsonRepresentation<TDetails>;
			/** 工具执行本身的用量（若有），不计入主模型上下文用量。 */
			usage?: Usage;
			/** 此工具对其他工具的调用。仅记入会话，不发送给模型。 */
			nestedCalls?: NestedToolCalls;
			isError: boolean;
			/** 创建结果时的 Unix 毫秒时间戳。 */
			timestamp: number;
			/** 用单调时钟测得的工具执行耗时，单位为毫秒。旧结果没有此值。 */
			durationMs?: number;
		}
	: never;

export type Message = SystemMessage | UserMessage | AssistantMessage | ToolResultMessage;

/** OpenAI 约束采样支持的语法变体。 */
export type GrammarFormat = "openai_lark" | "openai_regex";

export type GrammarVariants = Partial<Record<GrammarFormat, string>>;

/**
 * 可选的提供商端工具约束采样设置。`json_schema` 大致对应 API 中通过 JSON Schema 限制采样的 `strict` 选项。
 * 语法变体允许调用方为同一目标语言提供不同提供商所需的编码。
 */
export type ConstrainedSamplingConfig =
	| {
			type: "json_schema";
			strict: "prefer" | "require";
	  }
	| {
			type: "grammar";
			variants: GrammarVariants;
	  };

/**
 * 模型可调用的工具。`parameters` 是参数的 JSON Schema，可使用 pi-schema 构建器（也提供参数类型，
 * 参见 `@earendil-works/pi-schema` 的 `Static`）、TypeBox 模式或其他 JSON Schema 对象。
 */
export interface Tool<TParameters extends object = object> {
	name: string;
	description: string;
	parameters: TParameters;
	constrainedSampling?: false | ConstrainedSamplingConfig;
}

export interface ToolReference {
	name: string;
}

/**
 * 公开的流式入口（`Models.stream()`、`streamSimple()` 等）接收的请求输入。
 * `systemPrompt` 和 `tools` 是首条系统消息的简写，
 * `normalizeContext()` 在派发给提供商前将二者合并到该消息。
 */
export interface Context {
	systemPrompt?: string;
	messages: Message[];
	tools?: Tool[];
}

declare const transcriptContextBrand: unique symbol;

/**
 * 提供商及 API 实现接收的规范化请求上下文。系统消息承载提示词与工具声明。
 * 只有 `normalizeContext()` 生成此类型，防止原始 `Context` 被意外传给提供商。
 */
export type TranscriptContext = {
	messages: Message[];
	readonly [transcriptContextBrand]: true;
};

/**
 * AssistantMessageEventStream 的事件协议。
 * 成功时先发 `start`，再发增量事件，最后发 `done`。开始生成前准备失败可直接发 `error`，
 * 开始后失败也以 `error` 结束。直接调用 `streamSimple()` 且缺少认证时会同步抛错。
 * 增量事件和 `done` 不能早于 `start`。
 * `partial` 共享当前响应的实时状态，不是事件发生时的快照。文本与思考块在 `*_start` 时为空，
 * 随后只通过对应的 `*_delta` 增长，最终以 `*_end` 为准。
 * 被隐去的思考内容可能在开始时即已完整，没有增量。`toolcall_start` 中的参数取决于提供商，
 * 后续 JSON 更新由 `toolcall_delta` 携带。
 */
export type AssistantMessageEvent =
	| { type: "start"; partial: AssistantMessage }
	| { type: "text_start"; contentIndex: number; partial: AssistantMessage }
	| { type: "text_delta"; contentIndex: number; delta: string; partial: AssistantMessage }
	| { type: "text_end"; contentIndex: number; content: string; partial: AssistantMessage }
	| { type: "thinking_start"; contentIndex: number; partial: AssistantMessage }
	| { type: "thinking_delta"; contentIndex: number; delta: string; partial: AssistantMessage }
	| { type: "thinking_end"; contentIndex: number; content: string; partial: AssistantMessage }
	| { type: "toolcall_start"; contentIndex: number; partial: AssistantMessage }
	| { type: "toolcall_delta"; contentIndex: number; delta: string; partial: AssistantMessage }
	| { type: "toolcall_end"; contentIndex: number; toolCall: ToolCall; partial: AssistantMessage }
	| {
			type: "done";
			reason: Extract<StopReason, "stop" | "length" | "toolUse" | "deferred">;
			message: AssistantMessage;
	  }
	| { type: "error"; reason: Extract<StopReason, "aborted" | "error">; error: AssistantMessage };

/** 所有模型目录条目共有的字段。 */
export interface BaseModel<TApi extends string> {
	id: string;
	name: string;
	api: TApi;
	provider: ProviderId;
	baseUrl: string;
	input: ModelInputModality[];
	/** 提供商输入限制及适合缓存复用的预处理元数据。 */
	inputLimits?: ModelInputLimits;
	cost: ModelCost;
	headers?: Record<string, string>;
	/**
	 * 模型列表和模糊查询中相近匹配项的排序权重，数值越小越靠前，未设置时为 0。
	 * 跨提供商统一比较。提供商可用此项降低次要条目的优先级，如 llama.cpp 为预设模型文件创建的缓存副本。
	 */
	rank?: number;
	/** 在模型列表中随模型显示并参与搜索的简短说明，如 preset、hf cache。 */
	label?: string;
}

/** 可用于 `stream()` 等接口的对话模型。 */
export interface Model<TApi extends Api> extends BaseModel<TApi> {
	/** 类型可省略，默认视为对话模型。混合模型列表请用 `isModelType()` 收窄类型，避免直接比较 `type`。 */
	type?: "chat";
	reasoning: boolean;
	/** 将 Pi 思考级别映射为提供商或模型的专用值。缺少对应键时使用提供商默认值，null 表示不支持该级别。 */
	thinkingLevelMap?: ThinkingLevelMap;
	/** 不同保留档位的提示词缓存有效期。提供商缓存行为未知时省略。 */
	promptCache?: ModelPromptCache;
	contextWindow: number;
	maxTokens: number;
	/** 模型的默认采样参数。参见 {@link StreamOptions.samplingParams}，单次请求可逐键覆盖。 */
	samplingParams?: SamplingParams;
	/** 根据实际生效的 Pi 思考级别选择的采样参数覆盖值。 */
	samplingParamsByThinkingLevel?: SamplingParamsByThinkingLevel;
	/** 兼容 OpenAI 的 API 的兼容性覆盖值。省略时根据 baseUrl 自动推断。 */
	compat?: TApi extends "openai-completions"
		? OpenAICompletionsCompat
		: TApi extends "openai-responses"
			? OpenAIResponsesCompat
			: TApi extends "anthropic-messages"
				? AnthropicMessagesCompat
				: never;
}

export interface ModelTypeMap {
	chat: Model<Api>;
}

/** 目录条目的用途，决定 `Models` 中哪些操作接受该模型。 */
export type ModelType = keyof ModelTypeMap;

/** 提供商可列出的全部模型类型，可用 `isModelType()` 收窄。 */
export type AnyModel = ModelTypeMap[ModelType];
