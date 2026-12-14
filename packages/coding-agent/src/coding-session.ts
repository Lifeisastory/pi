/** 连接模型、项目指令、本地工具和会话历史。轮次调度由 Agent 负责，CLI 和 SDK 共用这里的装配逻辑。 */

import {
	Agent,
	type AgentMessage,
	type AgentOptions,
	type PrepareRequestContext,
	type StreamFn,
	type ThinkingLevel,
} from "@earendil-works/pi-agent-core";
import {
	type Api,
	clampThinkingLevel,
	cleanupSessionResources,
	getCurrentSystemMessage,
	type Model,
} from "@earendil-works/pi-ai";
import { getAgentDir } from "./config.ts";
import {
	type CompactionSettings,
	createSummarizer,
	DEFAULT_COMPACTION_SETTINGS,
	estimateContextTokens,
	prepareCompaction,
	shouldCompact,
} from "./core/compaction/engine.ts";
import { convertToLlm } from "./core/messages.ts";
import { loadProjectContextFiles } from "./core/project-context.ts";
import { SessionManager } from "./core/session-manager.ts";
import { buildSystemPrompt } from "./core/system-prompt.ts";
import { createLocalTools, type Tool, type ToolsOptions } from "./tools.ts";

export { SessionManager };

export interface CodingAgentOptions {
	model: Model<Api>;
	streamFn: StreamFn;
	sessionManager?: SessionManager;
	cwd?: string;
	agentDir?: string;
	thinkingLevel?: ThinkingLevel;
	shell?: "bash" | "powershell";
	tools?: ToolsOptions;
	blockImages?: boolean;
	customPrompt?: string;
	compaction?: Partial<CompactionSettings>;
	loop?: Pick<
		AgentOptions,
		| "beforeToolCall"
		| "afterToolCall"
		| "finishTurn"
		| "prepareRequest"
		| "prepareNextTurn"
		| "transformContext"
		| "toolExecution"
		| "transport"
		| "maxRetryDelayMs"
	>;
}

/** 管理单个会话。streamFn 背后的提供商由调用方管理。 */
export class CodingSession {
	readonly agent: Agent;
	readonly sessionManager: SessionManager;
	private readonly unsubscribe: () => void;
	private closing?: Promise<void>;

	constructor(agent: Agent, sessionManager: SessionManager) {
		this.agent = agent;
		this.sessionManager = sessionManager;
		// 只在消息结束后写入一次，避免将流式片段当成独立消息回放。
		this.unsubscribe = agent.subscribe((event) => {
			if (event.type !== "message_end") return;
			const message = event.message;
			if (message.role === "user" || message.role === "assistant" || message.role === "toolResult") {
				sessionManager.appendMessage(message);
			}
		});
	}

	async prompt(text: string): Promise<void> {
		if (this.closing) throw new Error("Session closed");
		if (!text.trim()) throw new Error("Empty prompt");
		await this.agent.prompt(text);
		const last = this.agent.state.messages.at(-1);
		if (last?.role === "assistant" && last.stopReason === "error") {
			throw new Error(last.errorMessage || "Model request failed");
		}
	}

	/** 把补充指令加入当前运行的队列，交由智能体循环在安全的时机取用。 */
	steer(text: string): void {
		if (!this.agent.state.isStreaming || this.closing) throw new Error("No active turn");
		this.agent.steer({ role: "user", content: [{ type: "text", text }], timestamp: Date.now() });
	}

	abort(): void {
		this.agent.clearAllQueues();
		this.agent.abort();
	}

	/** 先中止再等待智能体空闲，保证结束事件仍能写入会话。重复调用共用同一个清理任务。 */
	dispose(): Promise<void> {
		if (!this.closing) {
			this.abort();
			this.closing = this.agent.waitForIdle().then(() => {
				this.unsubscribe();
				cleanupSessionResources(this.sessionManager.getSessionId());
			});
		}
		return this.closing;
	}
}

/** 待处理的消息和工具结果入库后再检查上下文预算。 */
export async function compactSessionContext(
	{ model, context, thinkingLevel }: PrepareRequestContext,
	manager: SessionManager,
	options: CodingAgentOptions,
	signal?: AbortSignal,
	mode: "automatic" | "manual" = "automatic",
): Promise<AgentMessage[] | undefined> {
	const window = model.contextWindow;
	const config = options.compaction;
	if ((mode === "automatic" && config?.enabled === false) || window <= 0) return;
	const settings: CompactionSettings = {
		enabled: true,
		reserveTokens:
			config?.reserveTokens ?? Math.min(DEFAULT_COMPACTION_SETTINGS.reserveTokens, Math.floor(window / 4)),
		keepRecentTokens:
			config?.keepRecentTokens ?? Math.min(DEFAULT_COMPACTION_SETTINGS.keepRecentTokens, Math.floor(window / 3)),
	};
	if (
		!Number.isSafeInteger(settings.reserveTokens) ||
		settings.reserveTokens < 0 ||
		settings.reserveTokens >= window ||
		!Number.isSafeInteger(settings.keepRecentTokens) ||
		settings.keepRecentTokens < 0 ||
		settings.keepRecentTokens >= window - settings.reserveTokens
	) {
		throw new Error(
			"Compaction budgets must be non-negative integers whose sum is smaller than the model context window.",
		);
	}
	const entries = context.messages.some((m) => m.role === "compactionSummary") ? manager.getEntries() : undefined;
	const { tokens } = estimateContextTokens(context.messages, entries);
	if (mode === "automatic" && !shouldCompact(tokens, window, settings)) return;
	const history = entries ?? manager.getEntries();
	// 即使近期消息还没用满预算，用户也可以主动请求压缩。
	const preparation =
		prepareCompaction(history, settings) ??
		(mode === "manual" ? prepareCompaction(history, { ...settings, keepRecentTokens: 1 }) : undefined);
	if (!preparation) return;
	signal?.throwIfAborted();
	const { compact } = createSummarizer(async (model, context, request) => {
		request.signal?.throwIfAborted();
		return (await options.streamFn(model, context, request)).result();
	});
	const result = await compact(
		{ ...preparation, tokensBefore: tokens },
		model,
		undefined,
		undefined,
		undefined,
		signal,
		thinkingLevel,
	);
	signal?.throwIfAborted();
	// 摘要成功且未中止才追加检查点。回放时沿用当前系统消息，避免恢复过期的工具说明。
	manager.appendCompaction(result.summary, result.firstKeptEntryId, tokens, result.details, undefined, result.usage);
	const system = getCurrentSystemMessage(context.messages);
	const messages: AgentMessage[] = manager.buildSessionContext().messages.filter((m) => m.role !== "system");
	if (system) messages.unshift(system);
	return messages;
}

/** 基于当前工作目录和历史恢复会话。每次请求先检查上下文压缩，再让调用方的 prepareRequest 钩子处理更新后的上下文。 */
export function createCodingAgent(options: CodingAgentOptions): CodingSession {
	const { model, streamFn, shell } = options;
	const sessionManager = options.sessionManager ?? SessionManager.create(options.cwd ?? process.cwd());
	const cwd = sessionManager.getCwd();
	const previous = sessionManager.buildSessionContext();
	const thinkingLevel = clampThinkingLevel(model, options.thinkingLevel ?? (previous.thinkingLevel as ThinkingLevel));
	const tools = createLocalTools(cwd, options.tools, shell);
	const systemPrompt = buildSystemPrompt({
		customPrompt:
			options.customPrompt ??
			"You are a coding agent. Inspect the project, make focused changes, verify them and report results.",
		selectedTools: tools.map((tool) => tool.name),
		sections: {
			tools: tools.map((tool) => `- ${tool.name}: ${tool.promptSnippet}`).join("\n"),
			rules: [...new Set(tools.flatMap((tool) => tool.promptGuidelines ?? []))].join("\n"),
		},
		contextFiles: loadProjectContextFiles({ cwd, agentDir: options.agentDir ?? getAgentDir() }),
		model,
		cwd,
	});
	const context = { cwd, model, thinkingLevel, sessionManager };
	const agent: Agent = new Agent({
		...options.loop,
		async prepareRequest(request, signal) {
			const messages = await compactSessionContext(request, sessionManager, options, signal);
			if (!messages) return (await options.loop?.prepareRequest?.(request, signal)) ?? undefined;
			// 智能体的对话记录与运行中循环的快照分别存放在两个数组中，压缩后两边都要更新。
			agent.state.messages = messages;
			const context = { ...request.context, messages };
			const update = await options.loop?.prepareRequest?.({ ...request, context }, signal);
			return { ...update, context: update?.context ?? context };
		},
		streamFn(model, context, request) {
			// 取消工具调用后仍会产生结果。发送下一个请求之前必须检查中止信号。
			request?.signal?.throwIfAborted();
			return streamFn(model, context, request);
		},
		sessionId: sessionManager.getSessionId(),
		initialState: {
			model,
			thinkingLevel,
			systemPrompt,
			// 恢复出的旧系统消息可能包含仅在完整扩展宿主中可用的工具。
			messages: previous.messages.filter((message) => message.role !== "system"),
			tools: tools.map(
				(tool): Tool => ({
					...tool,
					execute: (id, params, signal, update) => tool.execute(id, params, signal, update, context),
				}),
			),
		},
		convertToLlm(messages) {
			const converted = convertToLlm(messages);
			if (!options.blockImages) return converted;
			return converted.map((message) => {
				if ((message.role !== "user" && message.role !== "toolResult") || !Array.isArray(message.content))
					return message;
				return {
					...message,
					content: message.content.map((block) =>
						block.type === "image" ? { type: "text" as const, text: "Image reading is disabled." } : block,
					),
				};
			});
		},
	});
	if (previous.model?.provider !== model.provider || previous.model.modelId !== model.id) {
		sessionManager.appendModelChange(model.provider, model.id);
	}
	if (!previous.messages.length || previous.thinkingLevel !== thinkingLevel) {
		sessionManager.appendThinkingLevelChange(thinkingLevel);
	}
	return new CodingSession(agent, sessionManager);
}
