/** 智能体循环与宿主共享的类型约定，覆盖请求准备、轮次调度、工具钩子和事件订阅。 */

import type {
	Api,
	AssistantMessage,
	AssistantMessageEvent,
	AssistantMessageEventStream,
	ImageContent,
	JsonValue,
	Message,
	Model,
	SimpleStreamOptions,
	TextContent,
	Tool,
	ToolResultMessage,
	TranscriptContext,
	Usage,
} from "@earendil-works/pi-ai";
import type { Static } from "@earendil-works/pi-schema";

/**
 * 智能体循环使用的流式请求函数。`Models.streamSimple` 符合此签名。
 *
 * 循环传入规范化的对话历史，系统提示词和工具声明都在系统消息中，
 * 不单独放在 `context.systemPrompt` 或 `context.tools` 上。
 *
 * 实现必须返回 AssistantMessageEventStream 或能解析为该流的 Promise。
 * 请求、模型或运行时失败时，不得直接抛出异常或拒绝 Promise。
 * 请通过流内的协议事件报告失败，并在最终 AssistantMessage 中设置 errorMessage，
 * 将 stopReason 设为 "error" 或 "aborted"。
 */
export type StreamFn = (
	model: Model<Api>,
	context: TranscriptContext,
	options?: SimpleStreamOptions,
) => AssistantMessageEventStream | Promise<AssistantMessageEventStream>;

/**
 * 同一条助手消息中多个工具调用的执行方式。
 *
 * - "sequential" 在上一个调用完成准备、执行和收尾之后，才开始下一个调用。
 * - "parallel" 按顺序预检，并发执行获准的调用。各工具完成时立即发出 `tool_execution_end`，
 *   等整批完成后再按照助手消息中的调用顺序发出结果消息。
 */
export type ToolExecutionMode = "sequential" | "parallel";

/**
 * 控制循环每次检查队列时取出并注入的消息数量。
 *
 * - "all" 取出当前队列中的全部消息。
 * - "one-at-a-time" 仅取出最早的一条，其余留到下次检查。
 */
export type QueueMode = "all" | "one-at-a-time";

/** 助手消息中的单个工具调用内容块。 */
export type AgentToolCall = Extract<AssistantMessage["content"][number], { type: "toolCall" }>;

/**
 * `beforeToolCall` 的返回值。
 * 返回 `{ block: true }` 可拦截工具调用，循环会生成一条错误结果。
 * `reason` 用作错误文本，省略时使用默认拦截提示。
 */
export interface BeforeToolCallResult {
	block?: boolean;
	reason?: string;
	/** 拦截此调用时，建议在该批次结束后停止。仅当整批所有最终结果均设为 true 时生效。 */
	terminate?: boolean;
}

/**
 * `afterToolCall` 返回的局部覆盖值。
 *
 * 按字段替换原结果，不递归合并。
 * - `content` 替换整个内容数组。
 * - `details` 替换全部详情。
 * - `isError` 替换错误标志。
 * - `usage` 替换工具用量。
 * - `terminate` 替换提前结束的建议。
 * - `structuredContent` 替换结构化内容。单独提供 `content` 会丢弃可能与新内容不一致的旧结构化结果。
 *   如需保留，请同时返回这两个字段。
 *
 * 除上述例外，省略的字段保留原值。
 */
export interface AfterToolCallResult {
	content?: (TextContent | ImageContent)[];
	details?: unknown;
	structuredContent?: JsonValue;
	isError?: boolean;
	/** 工具最终执行所产生的用量（如有），不计入主模型的上下文用量。 */
	usage?: Usage;
	/** 建议在当前批次结束后停止。仅当该批次所有最终结果都设为 true 时生效。 */
	terminate?: boolean;
}

/** 传给 `beforeToolCall` 的上下文。 */
export interface BeforeToolCallContext {
	/** 发起工具调用的助手消息。 */
	assistantMessage: AssistantMessage;
	/** `assistantMessage.content` 中原始的工具调用块。 */
	toolCall: AgentToolCall;
	/** 已按目标工具参数模式校验的参数。 */
	args: unknown;
	/** 准备工具调用时的智能体上下文。 */
	context: AgentContext;
}

/** 传给 `afterToolCall` 的上下文。 */
export interface AfterToolCallContext {
	/** 发起工具调用的助手消息。 */
	assistantMessage: AssistantMessage;
	/** `assistantMessage.content` 中原始的工具调用块。 */
	toolCall: AgentToolCall;
	/** 已按目标工具参数模式校验的参数。 */
	args: unknown;
	/** 应用 `afterToolCall` 覆盖值之前的原始执行结果。 */
	result: AgentToolResult<any>;
	/** 当前是否将执行结果视为错误。 */
	isError: boolean;
	/** 确定工具调用最终结果时的智能体上下文。 */
	context: AgentContext;
}

/** 传给轮次结束回调的上下文。 */
export interface AgentTurnContext {
	/** 完成本轮的助手消息。 */
	message: AssistantMessage;
	/** 本轮发出的工具结果消息。 */
	toolResults: ToolResultMessage[];
	/** 已追加本轮助手消息和工具结果的智能体上下文。 */
	context: AgentContext;
	/** 如果此时退出，循环将返回这些消息。新任务包含初始输入，续跑时不包含原有的上下文消息。 */
	newMessages: AgentMessage[];
}

/** {@link FinishTurn} 返回的调度决定。返回 undefined 保留默认调度。 */
export type AgentTurnDecision = { action: "continue" } | { action: "end" };

/**
 * 在本轮助手消息和所有工具结果就绪后、发出 `turn_end` 前调用。
 * 正常轮次中，`{ action: "continue" }` 保证再请求一次模型。工具结果、补充指令或后续任务触发的请求
 * 已经满足这一要求，不会重复请求。若都未触发，则仅用当前上下文继续一次。出错或取消时始终退出。
 */
export type FinishTurn = (
	turn: AgentTurnContext,
	signal?: AbortSignal,
) => AgentTurnDecision | void | Promise<AgentTurnDecision | undefined> | Promise<void>;

/** 下一次请求提供商之前，可替换的循环运行状态。 */
export interface AgentLoopTurnUpdate {
	/** 下一次请求使用的上下文。 */
	context?: AgentContext;
	/** 下一次请求前追加的消息，照常发出消息生命周期事件。 */
	messages?: AgentMessage[];
	/** 下一次请求使用的模型。 */
	model?: Model<any>;
	/** 下一次请求使用的思考级别。 */
	thinkingLevel?: ThinkingLevel;
}

/** 每次对话请求发出前可访问的运行状态。 */
export interface PrepareRequestContext {
	context: AgentContext;
	model: Model<any>;
	thinkingLevel: ThinkingLevel;
}

/** 为当前正在准备的请求提供的替换状态。 */
export type AgentRequestUpdate = Omit<AgentLoopTurnUpdate, "messages">;

/** 每次对话请求前调用，包括首次请求。调用时所有待处理消息已追加，相应事件也已发出。 */
export type PrepareRequest = (
	request: PrepareRequestContext,
	signal?: AbortSignal,
) => AgentRequestUpdate | void | Promise<AgentRequestUpdate | undefined> | Promise<void>;

export interface PrepareNextTurnContext extends AgentTurnContext {}

export interface AgentLoopConfig extends SimpleStreamOptions {
	model: Model<any>;

	/**
	 * 每次请求模型前，将 AgentMessage[] 转换成模型支持的 Message[]。
	 * 每条消息应转换为 SystemMessage、UserMessage、AssistantMessage 或 ToolResultMessage。
	 * 无法转换的消息（如仅供界面显示的通知和状态）应过滤掉。
	 *
	 * 禁止抛出异常或拒绝 Promise。失败时应返回安全的后备值，否则底层循环会被打断，无法发出完整的事件序列。
	 *
	 * @example
	 * ```typescript
	 * convertToLlm: (messages) => messages.flatMap(m => {
	 *   if (m.role === "custom") {
	 *     // 将自定义消息转换为用户消息
	 *     return [{ role: "user", content: m.content, timestamp: m.timestamp }];
	 *   }
	 *   if (m.role === "notification") {
	 *     // 过滤仅供界面显示的消息
	 *     return [];
	 *   }
	 *   // 原样保留标准模型消息
	 *   return [m];
	 * })
	 * ```
	 */
	convertToLlm: (messages: AgentMessage[]) => Message[] | Promise<Message[]>;

	/**
	 * 在 `convertToLlm` 之前执行的可选上下文变换。
	 * 适合在 AgentMessage 层裁剪旧消息以控制上下文窗口，或注入外部上下文。
	 *
	 * 禁止抛出异常或拒绝 Promise。失败时应返回原始消息或其他安全的后备值。
	 *
	 * @example
	 * ```typescript
	 * transformContext: async (messages) => {
	 *   if (estimateTokens(messages) > MAX_TOKENS) {
	 *     return pruneOldMessages(messages);
	 *   }
	 *   return messages;
	 * }
	 * ```
	 */
	transformContext?: (messages: AgentMessage[], signal?: AbortSignal) => Promise<AgentMessage[]>;

	/**
	 * 每次请求模型时动态解析 API 密钥。
	 * 工具执行耗时较长时，短期凭据（如 GitHub Copilot 的 OAuth 令牌）可能已过期。
	 * 禁止抛出异常或拒绝 Promise。没有可用密钥时返回 undefined。
	 */
	getApiKey?: (provider: string) => Promise<string | undefined> | string | undefined;

	/**
	 * 助手消息和全部工具结果发出后，在 `turn_end` 之前调用。
	 * `{ action: "end" }` 直接结束运行，跳过队列检查和下一次请求的准备。
	 * 正常轮次中，`{ action: "continue" }` 保证再请求一次模型。工具或队列已触发请求时不重复安排，
	 * 否则仅凭当前上下文继续一轮。返回 undefined 保留默认调度。出错或中止时始终退出。
	 */
	finishTurn?: FinishTurn;

	/**
	 * 每次对话请求前调用，包括首次请求。此时待处理消息均已追加。
	 * 返回的上下文、模型和思考级别会替换本次及后续请求的运行时设置。该钩子不检查队列。
	 */
	prepareRequest?: PrepareRequest;

	/**
	 * 确认需要继续时，在 `turn_end` 之后、下一轮开始之前调用。
	 * 返回新的上下文、模型、思考级别或待追加消息可调整下一轮。返回 undefined 沿用当前上下文和配置。
	 */
	prepareNextTurn?: (
		context: PrepareNextTurnContext,
	) => AgentLoopTurnUpdate | undefined | Promise<AgentLoopTurnUpdate | undefined>;

	/**
	 * 取出运行过程中需要注入对话的补充指令。
	 * 通常在本轮工具执行完毕后检查，除非 `finishTurn` 已结束本次运行。
	 * 取出的消息会在下一次模型请求前加入上下文，当前助手消息已发起的工具调用不会因此跳过。
	 *
	 * 禁止抛出异常或拒绝 Promise。没有补充指令时返回 []。
	 */
	getSteeringMessages?: () => Promise<AgentMessage[]>;

	/**
	 * 取出智能体原本会停止时才处理的后续任务。
	 * 只有工具和补充指令都不再触发下一轮时才检查。若返回了消息，循环将其加入上下文并开始新一轮。
	 *
	 * 禁止抛出异常或拒绝 Promise。没有后续任务时返回 []。
	 */
	getFollowUpMessages?: () => Promise<AgentMessage[]>;

	/**
	 * 工具执行模式。
	 * - "sequential" 逐项执行工具调用。
	 * - "parallel"（默认）按顺序预检，再并发执行获准的调用。按完成顺序发出 `tool_execution_end`，
	 *   最后按助手消息中的调用顺序发出结果消息。
	 */
	toolExecution?: ToolExecutionMode;

	/**
	 * 在参数校验通过后、工具执行前调用。
	 * 返回 `{ block: true }` 阻止执行，循环会生成工具错误结果。拦截结果也可设置 `terminate: true`，
	 * 参与判断整批工具是否建议提前结束。钩子需自行响应智能体传入的取消信号。
	 */
	beforeToolCall?: (context: BeforeToolCallContext, signal?: AbortSignal) => Promise<BeforeToolCallResult | undefined>;

	/**
	 * 在工具执行完毕后、发出 `tool_execution_end` 和结果消息前调用。
	 * 可返回 `AfterToolCallResult` 覆盖内容数组、详情、错误标志、用量、结构化内容或提前结束建议。
	 * 各字段整体替换，不做深度合并。仅替换可见内容时会清除旧结构化内容，其余省略的字段保留原值。
	 * 钩子需自行响应智能体传入的取消信号。
	 */
	afterToolCall?: (context: AfterToolCallContext, signal?: AbortSignal) => Promise<AfterToolCallResult | undefined>;
}

/**
 * 适用于支持推理的模型的思考级别。
 * 只有部分模型系列支持 "xhigh" 和 "max"。请通过 `@earendil-works/pi-ai` 的模型元数据确认支持范围。
 */
export type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

/**
 * 应用可通过 TypeScript 声明合并扩展自定义消息接口。
 *
 * @example
 * ```typescript
 * declare module "@earendil-works/pi-agent-core" {
 *   interface CustomAgentMessages {
 *     artifact: ArtifactMessage;
 *     notification: NotificationMessage;
 *   }
 * }
 * ```
 */
export interface CustomAgentMessages {
	// 默认留空，由应用通过声明合并扩展。
}

/**
 * AgentMessage 联合了模型消息和应用自定义消息。
 * 应用可在保留类型安全和标准消息兼容性的前提下添加新角色。
 */
export type AgentMessage = Message | CustomAgentMessages[keyof CustomAgentMessages];

/** 智能体公开状态。`tools` 和 `messages` 使用访问器，以便保存前浅拷贝传入的数组。 */
export interface AgentState {
	/**
	 * 重放历史中的系统消息后得到的当前系统提示词。
	 * 该属性只读。要调整提示词，请追加包含 `content` 或 `sections` 的系统消息。
	 * 在 `initialState` 中设置此值可初始化首条系统消息。
	 */
	readonly systemPrompt: string;
	/** 后续轮次使用的模型。 */
	model: Model<any>;
	/** 后续轮次请求的思考级别。 */
	thinkingLevel: ThinkingLevel;
	/**
	 * 实际可执行的工具集。赋值时浅拷贝最外层数组。
	 * 若与历史中声明的工具不同，下一次请求前会通过系统消息告知模型差异。
	 */
	set tools(tools: AgentTool<any>[]);
	get tools(): AgentTool<any>[];
	/** 对话历史。赋值时浅拷贝最外层数组。历史中的系统消息包含提示词和工具声明。 */
	set messages(messages: AgentMessage[]);
	get messages(): AgentMessage[];
	/** 处理新输入或继续已有对话时为 true。所有 `agent_end` 异步监听器完成后才会变为 false。 */
	readonly isStreaming: boolean;
	/** 当前流式响应中尚未完成的助手消息。 */
	readonly streamingMessage?: AgentMessage;
	/** 正在执行的工具调用 ID 集合。 */
	readonly pendingToolCalls: ReadonlySet<string>;
	/** 最近一次失败或中止的助手轮次所报告的错误信息。 */
	readonly errorMessage?: string;
}

/** 工具产生的中间结果或最终结果。 */
export interface AgentToolResult<T = JsonValue | undefined> {
	/** 返回给模型的文本或图片。 */
	content: (TextContent | ImageContent)[];
	/** 供日志记录或界面渲染使用的结构化详情，格式由工具自行定义。 */
	details: T;
	/**
	 * 供程序调用方使用的机器可读结果，需符合工具的 `outputSchema`。
	 * 此字段不发送给模型，模型仍读取 `content`。
	 */
	structuredContent?: JsonValue;
	/** 工具最终执行所产生的用量（如有），不计入主模型的上下文用量。 */
	usage?: Usage;
	/**
	 * 可用此标志报告失败而无需抛出异常。模型会将 `content` 视为错误结果，
	 * 界面和程序调用方仍能获取 `details` 与 `structuredContent`。
	 */
	isError?: boolean;
	/** 建议在当前批次结束后停止。仅当该批次所有最终结果都设为 true 时生效。 */
	terminate?: boolean;
}

/** 执行完钩子后确定的工具调用结果。 */
export interface AgentToolCallOutcome {
	toolCall: AgentToolCall;
	result: AgentToolResult<any>;
	isError: boolean;
	/** 用单调时钟测得的 `execute()` 耗时，单位为毫秒。未实际执行时省略。 */
	durationMs?: number;
}

/**
 * 工具通过此回调流式报告中间结果。
 * 回调仅在当前 `execute()` 执行期间有效，工具的 Promise 完成或失败后再调用会被忽略。
 */
export type AgentToolUpdateCallback<T = any> = (partialResult: AgentToolResult<T>) => void;

/**
 * 参数模式 `TParameters` 对应的参数类型。pi-schema 的 `Static<TParameters>` 推断构造函数声明的类型，
 * 常见 TypeBox 模式使用 TypeBox 的类型，其他模式回退为 `unknown`。`AgentTool<any>` 的参数类型为 `any`。
 */
export type AgentToolParams<TParameters> = IsAny<TParameters> extends true ? any : Static<TParameters>;

// 对约束为 `object` 的 `T`，`0 extends 1 & T` 会过早求值。这里的写法让判断推迟到传入具体类型之后。
type IsAny<T> = boolean extends (T extends never ? true : false) ? true : false;

/**
 * 智能体运行时使用的工具定义。`parameters` 可以是任意 JSON Schema 对象。
 * `execute` 收到的参数类型见 {@link AgentToolParams}。
 */
export interface AgentTool<TParameters extends object = object, TDetails = any> extends Tool<TParameters> {
	/** 界面显示的工具名称。 */
	label: string;
	/** 可选的参数兼容处理，在模式校验前调整原始参数。返回的对象必须符合 `TParameters`。 */
	prepareArguments?: (args: unknown) => AgentToolParams<TParameters>;
	/** 成功结果中 `structuredContent` 的 JSON Schema。声明此模式的工具应始终提供 `structuredContent`。 */
	outputSchema?: object;
	/**
	 * 执行工具调用。失败时应抛出异常或返回带有 `isError: true` 的结果。
	 * 仅在 `content` 中描述错误无法将调用标记为失败。
	 */
	execute: (
		toolCallId: string,
		params: AgentToolParams<TParameters>,
		signal?: AbortSignal,
		onUpdate?: AgentToolUpdateCallback<TDetails>,
	) => Promise<AgentToolResult<TDetails>>;
	/** 执行意图已持久化但实际结果未知时，用此策略决定能否安全重放。 */
	replay?: "never" | "safe";
	/**
	 * 单个工具的执行模式。
	 * - "sequential" 要求该工具与同批其他工具逐个执行。
	 * - "parallel" 允许与其他工具并发执行。
	 *
	 * 未指定时使用默认执行模式。
	 */
	executionMode?: ToolExecutionMode;
}

/** 传给底层智能体循环的上下文快照。 */
export interface AgentContext {
	/** 模型可见的对话历史。 */
	messages: AgentMessage[];
	/** 本次运行可执行的工具。 */
	tools?: AgentTool<any>[];
}

/**
 * 智能体发给界面的生命周期事件。
 * `agent_end` 是一次运行发出的最后一个事件，但 `Agent.subscribe()` 注册的异步监听器仍属本次运行。
 * 只有这些监听器全部完成后，智能体才进入空闲状态。
 */
export type AgentEvent =
	// 智能体生命周期
	| { type: "agent_start" }
	| { type: "agent_end"; messages: AgentMessage[] }
	// 轮次生命周期。每轮包含一次助手回复及其工具调用和结果。
	| { type: "turn_start" }
	| { type: "turn_end"; message: AgentMessage; toolResults: ToolResultMessage[] }
	// 消息生命周期，适用于系统、用户、助手和工具结果消息。
	| { type: "message_start"; message: AgentMessage }
	// 仅在流式接收助手消息时发出。
	| { type: "message_update"; message: AgentMessage; assistantMessageEvent: AssistantMessageEvent }
	| { type: "message_end"; message: AgentMessage }
	// 工具执行生命周期
	| { type: "tool_execution_start"; toolCallId: string; toolName: string; args: any }
	| { type: "tool_execution_update"; toolCallId: string; toolName: string; args: any; partialResult: any }
	| {
			type: "tool_execution_end";
			toolCallId: string;
			toolName: string;
			result: any;
			isError: boolean;
			/** 用单调时钟测得的 `execute()` 耗时，单位为毫秒。未实际执行时省略。 */
			durationMs?: number;
	  };
