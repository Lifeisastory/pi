/**
 * 长会话的上下文压缩逻辑。会话管理器负责读写，压缩完成后根据最新记录重新构造上下文。
 */

import type { AgentMessage, StreamFn, ThinkingLevel } from "@earendil-works/pi-agent-core";
import type {
	Api,
	AssistantMessage,
	Model,
	SimpleStreamOptions,
	SystemMessage,
	TranscriptContext,
	Usage,
} from "@earendil-works/pi-ai";
import {
	contentText,
	normalizeContext,
	type RetryCallbacks,
	type RetryPolicy,
	retryAssistantCall,
	uuidv7,
} from "@earendil-works/pi-ai";
import { convertToLlm } from "../messages.ts";
import {
	buildContextEntries,
	type CompactionEntry,
	type SessionEntry,
	sessionEntryToContextMessages,
} from "../session-manager.ts";
import { combineUsage } from "../usage-totals.ts";
import {
	computeFileLists,
	createFileOps,
	extractFileOpsFromMessage,
	type FileOperations,
	formatFileOperations,
	SUMMARIZATION_SYSTEM_PROMPT,
	serializeConversation,
} from "./utils.ts";

// ============================================================================
// 文件操作追踪
// ============================================================================

/** 存入 CompactionEntry.details 的文件操作记录。 */
export interface CompactionDetails {
	readFiles: string[];
	modifiedFiles: string[];
}

/**
 * 从消息和上一次压缩记录中提取文件操作。
 */
function extractFileOperations(
	messages: AgentMessage[],
	entries: SessionEntry[],
	prevCompactionIndex: number,
): FileOperations {
	const fileOps = createFileOps();

	// 如果上一次压缩由 Pi 生成，就继承其详情中的文件操作。
	if (prevCompactionIndex >= 0) {
		const prevCompaction = entries[prevCompactionIndex] as CompactionEntry;
		if (prevCompaction.details) {
			const details = prevCompaction.details as CompactionDetails;
			if (Array.isArray(details.readFiles)) {
				for (const f of details.readFiles) fileOps.read.add(f);
			}
			if (Array.isArray(details.modifiedFiles)) {
				for (const f of details.modifiedFiles) fileOps.edited.add(f);
			}
		}
	}

	// 从消息内的工具调用提取文件操作。
	for (const msg of messages) {
		extractFileOpsFromMessage(msg, fileOps);
	}

	return fileOps;
}

/** compact() 的返回结果，记录 ID 由 SessionManager 在保存时补充。 */
export interface CompactionResult<T = unknown> {
	summary: string;
	firstKeptEntryId: string;
	tokensBefore: number;
	estimatedTokensAfter?: number;
	/** 生成摘要所用的一次或多次模型请求的用量，若模型提供则记录。 */
	usage?: Usage;
	/** 扩展专用数据，例如 ArtifactIndex 或结构化压缩的版本标记。 */
	details?: T;
}

// ============================================================================
// 类型定义
// ============================================================================

export interface CompactionSettings {
	enabled: boolean;
	reserveTokens: number;
	keepRecentTokens: number;
}

export const DEFAULT_COMPACTION_SETTINGS: CompactionSettings = {
	enabled: true,
	reserveTokens: 16384,
	keepRecentTokens: 20000,
};

// ============================================================================
// Token 计数
// ============================================================================

/**
 * 根据用量计算上下文的 token 总数。优先使用原生 totalTokens 字段，缺失时将各项相加。
 */
export function calculateContextTokens(usage: Usage): number {
	return usage.totalTokens || usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
}

/**
 * 从助手消息中提取用量。跳过中止、错误和各项用量全为零的消息，它们不含有效的用量数据。
 */
function getAssistantUsage(msg: AgentMessage): Usage | undefined {
	if (msg.role === "assistant" && "usage" in msg) {
		const assistantMsg = msg as AssistantMessage;
		if (
			assistantMsg.stopReason !== "aborted" &&
			assistantMsg.stopReason !== "error" &&
			assistantMsg.usage &&
			calculateContextTokens(assistantMsg.usage) > 0
		) {
			return assistantMsg.usage;
		}
	}
	return undefined;
}

/**
 * 只有最近一次压缩后产生的用量才反映当前上下文。
 */
export function getLastAssistantUsage(entries: SessionEntry[]): Usage | undefined {
	for (let i = entries.length - 1; i >= 0; i--) {
		const entry = entries[i];
		if (entry.type === "compaction") return;
		if (entry.type === "message") {
			const usage = getAssistantUsage(entry.message);
			if (usage) return usage;
		}
	}
	return undefined;
}

export interface ContextUsageEstimate {
	tokens: number;
	usageTokens: number;
	trailingTokens: number;
	lastUsageIndex: number | null;
}

function getLastAssistantUsageInfo(messages: AgentMessage[]): { usage: Usage; index: number } | undefined {
	for (let i = messages.length - 1; i >= 0; i--) {
		const usage = getAssistantUsage(messages[i]);
		if (usage) return { usage, index: i };
	}
	return undefined;
}

/**
 * 优先根据最近一条有效助手消息的用量估算上下文大小。其后新增的消息用 estimateTokens 逐条估算。
 */
export function estimateContextTokens(messages: AgentMessage[], entries?: SessionEntry[]): ContextUsageEstimate {
	// 回放时摘要会移到保留的消息之前，所以只有文件中的记录顺序能区分已过期的用量。
	const usageInfo = !entries || getLastAssistantUsage(entries) ? getLastAssistantUsageInfo(messages) : undefined;

	if (!usageInfo) {
		let estimated = 0;
		for (const message of messages) {
			estimated += estimateTokens(message);
		}
		return {
			tokens: estimated,
			usageTokens: 0,
			trailingTokens: estimated,
			lastUsageIndex: null,
		};
	}

	const usageTokens = calculateContextTokens(usageInfo.usage);
	let trailingTokens = 0;
	for (let i = usageInfo.index + 1; i < messages.length; i++) {
		trailingTokens += estimateTokens(messages[i]);
	}

	return {
		tokens: usageTokens + trailingTokens,
		usageTokens,
		trailingTokens,
		lastUsageIndex: usageInfo.index,
	};
}

/**
 * 根据上下文用量判断是否应触发压缩。
 */
export function shouldCompact(contextTokens: number, contextWindow: number, settings: CompactionSettings): boolean {
	if (!settings.enabled) return false;
	return contextTokens > contextWindow - settings.reserveTokens;
}

// ============================================================================
// 切分点检测
// ============================================================================

const ESTIMATED_IMAGE_CHARS = 4800;

function estimateTextAndImageContentChars(content: string | Array<{ type: string; text?: string }>): number {
	if (typeof content === "string") {
		return content.length;
	}

	let chars = 0;
	for (const block of content) {
		if (block.type === "text" && block.text) {
			chars += block.text.length;
		} else if (block.type === "image") {
			chars += ESTIMATED_IMAGE_CHARS;
		}
	}
	return chars;
}

/**
 * 按每 4 个字符约 1 个 token 估算消息大小。这种保守估计往往偏高。
 */
export function estimateTokens(message: AgentMessage): number {
	let chars = 0;

	switch (message.role) {
		case "system": {
			const system = message as SystemMessage;
			chars = estimateTextAndImageContentChars(system.content);
			if (system.sections) {
				for (const section of Object.values(system.sections)) {
					if (section) chars += section.length;
				}
			}
			if (system.toolsAdded) chars += JSON.stringify(system.toolsAdded).length;
			return Math.ceil(chars / 4);
		}
		case "user": {
			chars = estimateTextAndImageContentChars(
				(message as { content: string | Array<{ type: string; text?: string }> }).content,
			);
			return Math.ceil(chars / 4);
		}
		case "assistant": {
			const assistant = message as AssistantMessage;
			for (const block of assistant.content) {
				if (block.type === "text") {
					chars += block.text.length;
				} else if (block.type === "thinking") {
					chars += block.thinking.length;
				} else if (block.type === "toolCall") {
					chars += block.name.length + JSON.stringify(block.arguments).length;
				}
			}
			return Math.ceil(chars / 4);
		}
		case "custom":
		case "toolResult": {
			chars = estimateTextAndImageContentChars(message.content);
			return Math.ceil(chars / 4);
		}
		case "bashExecution": {
			// 以 !! 开头的命令输出不进入模型上下文，详见 convertToLlm。
			if (message.excludeFromContext) return 0;
			chars = message.command.length + message.output.length;
			return Math.ceil(chars / 4);
		}
		case "compactionSummary": {
			chars = message.summary.length;
			return Math.ceil(chars / 4);
		}
	}

	return 0;
}

function isCutPointMessage(message: AgentMessage): boolean {
	switch (message.role) {
		case "user":
		case "assistant":
		case "bashExecution":
		case "custom":

		case "compactionSummary":
			return true;
		case "toolResult":
			return false;
	}
	return false;
}

function isTurnStartMessage(message: AgentMessage): boolean {
	switch (message.role) {
		case "user":
		case "bashExecution":
		case "custom":

		case "compactionSummary":
			return true;
		case "assistant":
		case "toolResult":
			return false;
	}
	return false;
}

function isTurnStartEntry(entry: SessionEntry): boolean {
	if (entry.type === "compaction") {
		return false;
	}
	return sessionEntryToContextMessages(entry).some(isTurnStartMessage);
}

/**
 * 查找上下文中可见的用户类消息或助手消息的下标。工具结果必须紧随相应调用，不能从结果处切分。从带工具调用的助手消息处切分时，
 * 后续结果会一同保留。
 */
function findValidCutPoints(entries: SessionEntry[], startIndex: number, endIndex: number): number[] {
	const cutPoints: number[] = [];
	for (let i = startIndex; i < endIndex; i++) {
		const entry = entries[i];
		if (entry.type === "compaction") {
			continue;
		}
		if (sessionEntryToContextMessages(entry).some(isCutPointMessage)) {
			cutPoints.push(i);
		}
	}
	return cutPoints;
}

/**
 * 查找指定记录所属轮次的起点，即上下文中可见的用户角色消息。此前找不到起点时返回 -1。
 */
export function findTurnStartIndex(entries: SessionEntry[], entryIndex: number, startIndex: number): number {
	for (let i = entryIndex; i >= startIndex; i--) {
		if (isTurnStartEntry(entries[i])) {
			return i;
		}
	}
	return -1;
}

export interface CutPointResult {
	/** 首条保留记录的下标。 */
	firstKeptEntryIndex: number;
	/** 被拆分轮次的起始用户消息下标。没有拆分时为 -1。 */
	turnStartIndex: number;
	/** 是否在轮次内切分，即切分点是否落在非用户消息上。 */
	isSplitTurn: boolean;
}

/**
 * 在 `[startIndex, endIndex)` 中从后往前累加消息的估算大小，
 * 找到可保留约 `keepRecentTokens` 个 token 的切分点。
 *
 * 只能从用户或助手消息处切分，不能从工具结果处切分。若从发起工具调用的助手消息处切分，后面的工具结果也一起保留。
 *
 * 返回的 CutPointResult 中，firstKeptEntryIndex 标明保留起点，
 * isSplitTurn 标明是否拆分轮次，turnStartIndex 标明被拆分轮次的起始用户消息。
 */
export function findCutPoint(
	entries: SessionEntry[],
	startIndex: number,
	endIndex: number,
	keepRecentTokens: number,
): CutPointResult {
	const cutPoints = findValidCutPoints(entries, startIndex, endIndex);

	if (cutPoints.length === 0) {
		return { firstKeptEntryIndex: startIndex, turnStartIndex: -1, isSplitTurn: false };
	}

	// 从最新记录开始向前累加消息的估算大小。
	let accumulatedTokens = 0;
	let cutIndex = cutPoints[0]; // 默认从第一条消息开始保留，跳过文件头。

	for (let i = endIndex - 1; i >= startIndex; i--) {
		const entry = entries[i];
		const messageTokens = sessionEntryToContextMessages(entry).reduce(
			(sum, message) => sum + estimateTokens(message),
			0,
		);
		if (messageTokens === 0) continue;
		accumulatedTokens += messageTokens;

		// 检查累计用量是否达到预算。
		if (accumulatedTokens >= keepRecentTokens) {
			// 优先选取当前记录处或其后的最近有效切分点。若末尾工具结果本身已超出预算，保留其前面的助手工具调用，避免退回到第一条消息。
			cutIndex = cutPoints.find((candidate) => candidate >= i) ?? cutPoints[cutPoints.length - 1];
			break;
		}
	}

	// 从 cutIndex 向前扫描，把相邻且不影响上下文的元数据记录一并保留。
	while (cutIndex > startIndex) {
		const prevEntry = entries[cutIndex - 1];
		// 遇到压缩边界或上下文中可见的记录就停止。
		if (prevEntry.type === "compaction" || sessionEntryToContextMessages(prevEntry).length > 0) {
			break;
		}
		cutIndex--;
	}

	// 判断切分点是否在轮次中间。
	const cutEntry = entries[cutIndex];
	const startsTurn = isTurnStartEntry(cutEntry);
	const turnStartIndex = startsTurn ? -1 : findTurnStartIndex(entries, cutIndex, startIndex);

	return {
		firstKeptEntryIndex: cutIndex,
		turnStartIndex,
		isSplitTurn: !startsTurn && turnStartIndex !== -1,
	};
}

// ============================================================================
// 生成摘要
// ============================================================================

const SUMMARIZATION_PROMPT = `The messages above are a conversation to summarize. Create a structured context checkpoint summary that another LLM will use to continue the work.

Use this EXACT format:

## Goal
[What is the user trying to accomplish? Can be multiple items if the session covers different tasks.]

## Constraints & Preferences
- [Any constraints, preferences, or requirements mentioned by user]
- [Or "(none)" if none were mentioned]

## Progress
### Done
- [x] [Completed tasks/changes]

### In Progress
- [ ] [Current work]

### Blocked
- [Issues preventing progress, if any]

## Key Decisions
- **[Decision]**: [Brief rationale]

## Next Steps
1. [Ordered list of what should happen next]

## Critical Context
- [Any data, examples, or references needed to continue]
- [Or "(none)" if not applicable]

Keep each section concise. Preserve exact file paths, function names, and error messages.`;

const UPDATE_SUMMARIZATION_INSTRUCTIONS = `Update the existing structured summary with new information. RULES:
- PRESERVE all existing information from the previous summary
- ADD new progress, decisions, and context from the new messages
- UPDATE the Progress section: move items from "In Progress" to "Done" when completed
- UPDATE "Next Steps" based on what was accomplished
- PRESERVE exact file paths, function names, and error messages
- If something is no longer relevant, you may remove it

Use this EXACT format:

## Goal
[Preserve existing goals, add new ones if the task expanded]

## Constraints & Preferences
- [Preserve existing, add new ones discovered]

## Progress
### Done
- [x] [Include previously done items AND newly completed items]

### In Progress
- [ ] [Current work - update based on progress]

### Blocked
- [Current blockers - remove if resolved]

## Key Decisions
- **[Decision]**: [Brief rationale] (preserve all previous, add new)

## Next Steps
1. [Update based on current state]

## Critical Context
- [Preserve important context, add new if needed]

Keep each section concise. Preserve exact file paths, function names, and error messages.`;

const UPDATE_SUMMARIZATION_PROMPT = `The messages above are NEW conversation messages to incorporate into the existing summary provided in <previous-summary> tags.

${UPDATE_SUMMARIZATION_INSTRUCTIONS}`;

/**
 * 如果摘要响应不能安全写入会话，返回错误信息。因长度限制而停止的响应只包含部分文本，不能用作会话检查点。
 */
export function getSummarizationFailure(response: AssistantMessage, label: string): string | undefined {
	if (response.stopReason === "error") {
		return `${label} failed: ${response.errorMessage || "Unknown error"}`;
	}
	if (response.stopReason === "length") {
		return `${label} failed: generation hit the token cap and the summary is incomplete`;
	}

	if (response.stopReason === "aborted") return `${label} aborted`;
	if (!response.content.some((block) => block.type === "toolCall") && !contentText(response.content).trim())
		return `${label} failed: empty summary`;
	return undefined;
}

function createSummarizationOptions(
	model: Model<Api>,
	apiKey: string | undefined,
	headers: Record<string, string> | undefined,
	env: Record<string, string> | undefined,
	signal: AbortSignal | undefined,
	thinkingLevel: ThinkingLevel | undefined,
	sessionId: string | undefined,
): SimpleStreamOptions {
	const options: SimpleStreamOptions = { signal, apiKey, headers, env, sessionId };
	if (model.reasoning && thinkingLevel && thinkingLevel !== "off") {
		options.reasoning = thinkingLevel;
	}
	return options;
}

function buildSummarizationContext(promptText: string): TranscriptContext {
	return normalizeContext({
		systemPrompt: SUMMARIZATION_SYSTEM_PROMPT,
		messages: [
			{
				role: "user",
				content: [{ type: "text", text: promptText }],
				timestamp: Date.now(),
			},
		],
	});
}
export interface CompactionPreparation {
	/** 首条保留记录的 UUID。 */
	firstKeptEntryId: string;
	/** 将被摘要替代并移出当前上下文的消息。 */
	messagesToSummarize: AgentMessage[];
	/** 拆分轮次时，用于生成该轮前半段摘要的消息。 */
	turnPrefixMessages: AgentMessage[];
	/** 是否在轮次中间切分。 */
	isSplitTurn: boolean;
	tokensBefore: number;
	/** 上一次压缩的摘要，用于增量更新。 */
	previousSummary?: string;
	/** 从 messagesToSummarize 提取的文件操作。 */
	fileOps: FileOperations;
	/** 压缩设置。 */
	settings: CompactionSettings;
}

/** 只选择一次要压缩的历史前缀。切分处的助手消息和对应工具结果必须成组保留。 */
export function prepareCompaction(
	entries: SessionEntry[],
	settings: CompactionSettings,
): CompactionPreparation | undefined {
	if (!entries.length || entries.at(-1)?.type === "compaction") return;
	const active = buildContextEntries(entries);
	const previous = active[0]?.type === "compaction" ? active[0] : undefined;
	const start = previous ? 1 : 0;
	const cut = findCutPoint(active, start, active.length, settings.keepRecentTokens);
	const firstKept = active[cut.firstKeptEntryIndex];
	if (!firstKept || cut.firstKeptEntryIndex <= start) return;
	const historyEnd = cut.isSplitTurn ? cut.turnStartIndex : cut.firstKeptEntryIndex;
	const messages = active
		.slice(start, historyEnd)
		.flatMap(sessionEntryToContextMessages)
		.filter((m) => m.role !== "system");
	const prefix = active
		.slice(historyEnd, cut.firstKeptEntryIndex)
		.flatMap(sessionEntryToContextMessages)
		.filter((m) => m.role !== "system");
	if (!messages.length && !prefix.length) return;
	const fileOps = extractFileOperations([...messages, ...prefix], active, previous ? 0 : -1);
	return {
		firstKeptEntryId: firstKept.id,
		messagesToSummarize: messages,
		turnPrefixMessages: prefix,
		isSplitTurn: cut.isSplitTurn,
		tokensBefore: estimateContextTokens(active.flatMap(sessionEntryToContextMessages), entries).tokens,
		previousSummary: previous?.summary,
		fileOps,
		settings,
	};
}

const TURN_PREFIX_SUMMARIZATION_PROMPT = `The messages above are earlier context from an ongoing conversation. Later messages are stored separately and do not need to be reconstructed.

Create a concise checkpoint of the user's request and the progress shown above. This checkpoint will be placed before the later messages so the conversation can continue with the necessary context.

## Original Request
[What did the user ask for?]

## Progress So Far
- [Key decisions and work completed in these messages]

## Context Needed to Continue
- [Information from these messages needed to understand the later work]

Only summarize information explicitly present above. Do not infer or recreate later messages.`;

/** 沿用会话的提供商发起摘要请求，避免再次加载模型目录。 */
export function createSummarizer(
	completeSimple: (
		model: Model<Api>,
		context: TranscriptContext,
		options: SimpleStreamOptions,
	) => Promise<AssistantMessage>,
) {
	/**
	 * 所有压缩摘要请求都从此处发出。用 {@link retryAssistantCall} 包装单次模型调用，
	 * 使流式响应意外中断（例如 `terminated` 或套接字关闭）时能按配置重试。确定性错误和主动中止会立即返回，
	 * 详见 {@link retryAssistantCall}。
	 */
	async function completeSummarization(
		model: Model<Api>,
		context: TranscriptContext,
		options: SimpleStreamOptions,
		streamFn?: StreamFn,
		retry?: RetryPolicy,
		callbacks?: RetryCallbacks,
	): Promise<AssistantMessage> {
		// 一次性摘要无需写入提示词缓存。优先沿用调用方提供的路由信息，没有会话 ID 时生成新的路由 ID。
		const requestOptions: SimpleStreamOptions = {
			...options,
			cacheRetention: "none",
			sessionId: options.sessionId ?? uuidv7(),
		};
		const produce = async (): Promise<AssistantMessage> =>
			streamFn
				? (await streamFn(model, context, requestOptions)).result()
				: completeSimple(model, context, requestOptions);
		return retryAssistantCall(produce, retry, requestOptions.signal, callbacks);
	}

	/**
	 * 调用模型生成对话摘要。若提供 previousSummary，则用更新提示词合并新旧内容。
	 */
	async function generateSummary(
		currentMessages: AgentMessage[],
		model: Model<Api>,
		// 该参数已停用，为现有调用方保留。摘要使用模型的输出上限（#9512）。
		_reserveTokens: number | undefined,
		apiKey: string | undefined,
		headers?: Record<string, string>,
		signal?: AbortSignal,
		customInstructions?: string,
		previousSummary?: string,
		thinkingLevel?: ThinkingLevel,
		streamFn?: StreamFn,
		env?: Record<string, string>,
		retry?: RetryPolicy,
		callbacks?: RetryCallbacks,
		sessionId?: string,
	): Promise<string> {
		return (
			await generateSummaryWithUsage(
				currentMessages,
				model,
				_reserveTokens,
				apiKey,
				headers,
				signal,
				customInstructions,
				previousSummary,
				thinkingLevel,
				streamFn,
				env,
				retry,
				callbacks,
				sessionId,
			)
		).text;
	}

	/** 构建独立摘要请求所需的提供商上下文。 */
	/** 生成或更新对话摘要，并返回提供商报告的用量。 */
	async function generateSummaryWithUsage(
		currentMessages: AgentMessage[],
		model: Model<Api>,
		// 该参数已停用，为现有调用方保留。摘要使用模型的输出上限（#9512）。
		_reserveTokens: number | undefined,
		apiKey: string | undefined,
		headers?: Record<string, string>,
		signal?: AbortSignal,
		customInstructions?: string,
		previousSummary?: string,
		thinkingLevel?: ThinkingLevel,
		streamFn?: StreamFn,
		env?: Record<string, string>,
		retry?: RetryPolicy,
		callbacks?: RetryCallbacks,
		sessionId?: string,
	): Promise<{ text: string; usage: Usage }> {
		// 有旧摘要时使用更新提示词，否则使用初始提示词。
		let basePrompt = previousSummary ? UPDATE_SUMMARIZATION_PROMPT : SUMMARIZATION_PROMPT;
		if (customInstructions) {
			basePrompt = `${basePrompt}\n\nAdditional focus: ${customInstructions}`;
		}

		// 先转为模型消息，处理 bashExecution、custom 等自定义类型，再将对话序列化为文本，避免模型接着对话作答。
		const llmMessages = convertToLlm(currentMessages);
		const conversationText = serializeConversation(llmMessages);

		// 用标签包裹对话内容，再构造提示词。
		let promptText = `<conversation>\n${conversationText}\n</conversation>\n\n`;
		if (previousSummary) {
			promptText += `<previous-summary>\n${previousSummary}\n</previous-summary>\n\n`;
		}
		promptText += basePrompt;

		const completionOptions = createSummarizationOptions(
			model,
			apiKey,
			headers,
			env,
			signal,
			thinkingLevel,
			sessionId,
		);

		const response = await completeSummarization(
			model,
			buildSummarizationContext(promptText),
			completionOptions,
			streamFn,
			retry,
			callbacks,
		);

		const failure = getSummarizationFailure(response, "Summarization");
		if (failure) {
			throw new Error(failure);
		}
		if (response.content.some((block) => block.type === "toolCall")) {
			throw new Error("Summarization attempted to call a tool");
		}

		const textContent = contentText(response.content);

		return { text: textContent, usage: response.usage };
	}
	/**
	 * 根据准备好的数据生成压缩摘要，返回 CompactionResult。SessionManager 在保存时补充记录 ID。
	 *
	 * @param preparation - prepareCompaction() 预先计算的切分结果
	 * @param customInstructions - 可选的摘要侧重点
	 * @param sessionId - 可选的路由会话 ID，透传该值不会启用提示词缓存
	 */
	async function compact(
		preparation: CompactionPreparation,
		model: Model<Api>,
		apiKey: string | undefined,
		headers?: Record<string, string>,
		customInstructions?: string,
		signal?: AbortSignal,
		thinkingLevel?: ThinkingLevel,
		streamFn?: StreamFn,
		env?: Record<string, string>,
		retry?: RetryPolicy,
		callbacks?: RetryCallbacks,
		sessionId?: string,
	): Promise<CompactionResult> {
		const {
			firstKeptEntryId,
			messagesToSummarize,
			turnPrefixMessages,
			isSplitTurn,
			tokensBefore,
			previousSummary,
			fileOps,
		} = preparation;

		const split = isSplitTurn && turnPrefixMessages.length > 0;
		const history =
			messagesToSummarize.length || !split
				? await generateSummaryWithUsage(
						messagesToSummarize,
						model,
						undefined,
						apiKey,
						headers,
						signal,
						customInstructions,
						previousSummary,
						thinkingLevel,
						streamFn,
						env,
						retry,
						callbacks,
						sessionId,
					)
				: undefined;
		let summary = history?.text ?? previousSummary ?? "No prior history.";
		let summaryUsage = history?.usage;
		if (split) {
			signal?.throwIfAborted();
			const prefix = await generateTurnPrefixSummary(
				turnPrefixMessages,
				model,
				apiKey,
				headers,
				env,
				signal,
				thinkingLevel,
				streamFn,
				retry,
				callbacks,
				sessionId,
				customInstructions,
			);
			summary += `\n\n---\n\n**Turn Context (split turn):**\n\n${prefix.text}`;
			summaryUsage = summaryUsage ? combineUsage(summaryUsage, prefix.usage) : prefix.usage;
		}
		// 计算文件列表并附加到摘要末尾。
		const { readFiles, modifiedFiles } = computeFileLists(fileOps);
		summary += formatFileOperations(readFiles, modifiedFiles);

		if (!firstKeptEntryId) {
			throw new Error("First kept entry has no UUID - invalid session boundary");
		}

		return {
			summary,
			firstKeptEntryId,
			tokensBefore,
			usage: summaryUsage,
			details: { readFiles, modifiedFiles } as CompactionDetails,
		};
	}

	/**
	 * 拆分轮次时，为该轮的前半段生成摘要。
	 */
	async function generateTurnPrefixSummary(
		messages: AgentMessage[],
		model: Model<Api>,
		apiKey: string | undefined,
		headers?: Record<string, string>,
		env?: Record<string, string>,
		signal?: AbortSignal,
		thinkingLevel?: ThinkingLevel,
		streamFn?: StreamFn,
		retry?: RetryPolicy,
		callbacks?: RetryCallbacks,
		sessionId?: string,
		customInstructions?: string,
	): Promise<{ text: string; usage: Usage }> {
		const llmMessages = convertToLlm(messages);
		const conversationText = serializeConversation(llmMessages);
		let promptText = `# Conversation\n${conversationText}\n\n# Instructions\n${TURN_PREFIX_SUMMARIZATION_PROMPT}`;
		if (customInstructions) {
			promptText = `${promptText}\n\nAdditional focus: ${customInstructions}`;
		}

		const response = await completeSummarization(
			model,
			buildSummarizationContext(promptText),
			createSummarizationOptions(model, apiKey, headers, env, signal, thinkingLevel, sessionId),
			streamFn,
			retry,
			callbacks,
		);

		const failure = getSummarizationFailure(response, "Turn prefix summarization");
		if (failure) {
			throw new Error(failure);
		}
		if (response.content.some((block) => block.type === "toolCall")) {
			throw new Error("Turn prefix summarization attempted to call a tool");
		}

		return {
			text: contentText(response.content),
			usage: response.usage,
		};
	}

	return { completeSummarization, generateSummary, generateSummaryWithUsage, compact };
}
