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

/** Owns a single conversation. The caller owns the provider behind streamFn. */
export class CodingSession {
	readonly agent: Agent;
	readonly sessionManager: SessionManager;
	private readonly unsubscribe: () => void;
	private closing?: Promise<void>;

	constructor(agent: Agent, sessionManager: SessionManager) {
		this.agent = agent;
		this.sessionManager = sessionManager;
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

	steer(text: string): void {
		if (!this.agent.state.isStreaming || this.closing) throw new Error("No active turn");
		this.agent.steer({ role: "user", content: [{ type: "text", text }], timestamp: Date.now() });
	}

	abort(): void {
		this.agent.clearAllQueues();
		this.agent.abort();
	}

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

/** Check the budget after pending messages and tool results have been recorded. */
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
	// Explicit compaction can be requested before the normal recent-history budget is full.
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
	manager.appendCompaction(result.summary, result.firstKeptEntryId, tokens, result.details, undefined, result.usage);
	const system = getCurrentSystemMessage(context.messages);
	const messages: AgentMessage[] = manager.buildSessionContext().messages.filter((m) => m.role !== "system");
	if (system) messages.unshift(system);
	return messages;
}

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
			// The agent's transcript and the running loop snapshot are separate arrays.
			agent.state.messages = messages;
			const context = { ...request.context, messages };
			const update = await options.loop?.prepareRequest?.({ ...request, context }, signal);
			return { ...update, context: update?.context ?? context };
		},
		streamFn(model, context, request) {
			// A cancelled tool still produces a result. Stop before dispatching the next request.
			request?.signal?.throwIfAborted();
			return streamFn(model, context, request);
		},
		sessionId: sessionManager.getSessionId(),
		initialState: {
			model,
			thinkingLevel,
			systemPrompt,
			// A restored system message may advertise tools from the full extension host.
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
