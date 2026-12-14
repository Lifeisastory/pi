// 规范化和回放会话记录中的系统指令与工具变更，再按目标 API 的能力决定哪些变更可以留在原位置。

import type { Context, Message, SystemMessage, Tool, ToolReference, TranscriptContext } from "../types.ts";
import { contentText, getSystemMessageText } from "./text.ts";

export type { TranscriptContext } from "../types.ts";

/** 根据提示词和工具集构建首条系统消息。二者均为空时返回 undefined，使空会话记录保持为空。 */
export function createInitialSystemMessage(
	systemPrompt: string | undefined,
	tools: Tool[] | undefined,
): SystemMessage | undefined {
	const hasSystemPrompt = systemPrompt !== undefined && systemPrompt.length > 0;
	const hasTools = tools !== undefined && tools.length > 0;
	if (!hasSystemPrompt && !hasTools) return undefined;
	return {
		role: "system",
		content: systemPrompt ?? "",
		...(hasTools ? { toolsAdded: tools } : {}),
		timestamp: 0,
	};
}

/**
 * 将 `Context.systemPrompt` 和 `Context.tools` 合并到首条系统消息中。
 * 这是生成 {@link TranscriptContext} 的唯一入口，所有面向提供商的函数都接收其结果。
 */
export function normalizeContext(context: Context): TranscriptContext {
	const initialMessage = createInitialSystemMessage(context.systemPrompt, context.tools);
	const messages = initialMessage ? [initialMessage, ...context.messages] : context.messages;
	return { messages } as TranscriptContext;
}

/** 允许传入任何消息列表。回放函数只读取角色为 system 的记录，含自定义消息角色的智能体会话记录无需预先过滤。 */
export type TranscriptMessages = readonly { role: string }[];

function isSystemMessage(message: { role: string }): message is SystemMessage {
	return message.role === "system";
}

/** 会话记录以系统消息开头时，返回该消息。 */
export function getInitialSystemMessage(messages: TranscriptMessages): SystemMessage | undefined {
	const first = messages[0];
	return first && isSystemMessage(first) ? first : undefined;
}

/** 对于在消息列表外传递提示词的 API，移除首条系统消息。 */
export function withoutInitialSystemMessage(messages: Message[]): Message[] {
	return getInitialSystemMessage(messages) ? messages.slice(1) : messages;
}

/** 依次应用会话记录中的各次变更，得到当前可用工具。 */
export function getCurrentTools(messages: TranscriptMessages): Tool[] {
	const tools = new Map<string, Tool>();
	for (const message of messages) {
		if (!isSystemMessage(message)) continue;
		for (const tool of message.toolsRemoved ?? []) tools.delete(tool.name);
		for (const tool of message.toolsAdded ?? []) tools.set(tool.name, tool);
	}
	return [...tools.values()];
}

/**
 * 将全部系统消息按序回放并合并到开头，得到当前提示词和工具。
 * 将后续 `content` 追加至基础提示词，按名称更新 `sections`，用 {@link getCurrentTools} 计算工具集。
 */
export function getCurrentSystemMessage(messages: TranscriptMessages): SystemMessage | undefined {
	const content: string[] = [];
	const sections = new Map<string, string>();
	let timestamp: number | undefined;
	for (const message of messages) {
		if (!isSystemMessage(message)) continue;
		timestamp ??= message.timestamp;
		const text = contentText(message.content);
		if (text.length > 0) content.push(text);
		for (const [name, value] of Object.entries(message.sections ?? {})) {
			if (value === null) sections.delete(name);
			else sections.set(name, value);
		}
	}
	const tools = getCurrentTools(messages);
	if (timestamp === undefined && tools.length === 0) return undefined;
	return {
		role: "system",
		content: content.join("\n\n"),
		...(sections.size > 0 ? { sections: Object.fromEntries(sections) } : {}),
		...(tools.length > 0 ? { toolsAdded: tools } : {}),
		timestamp: timestamp ?? 0,
	};
}

/** 回放全部系统消息后渲染当前系统提示词文本。 */
export function getCurrentSystemPrompt(messages: TranscriptMessages): string {
	const message = getCurrentSystemMessage(messages);
	return message ? getSystemMessageText(message) : "";
}

/** 为不支持对话中途插入系统消息的 API 重建会话记录，将回放生成的系统消息置于开头并移除后续系统消息。 */
export function collapseSystemMessages(context: TranscriptContext): TranscriptContext {
	const head = getCurrentSystemMessage(context.messages);
	const messages = context.messages.filter((message) => message.role !== "system");
	return { messages: head ? [head, ...messages] : messages } as TranscriptContext;
}

/** 模型支持时保留后续系统消息的原始位置，否则合并。 */
export function resolveTranscript(
	context: TranscriptContext,
	supportsMidConvoSystemMessages: boolean | undefined,
): TranscriptContext {
	return supportsMidConvoSystemMessages ? context : collapseSystemMessages(context);
}

/** 比较或持久化工具声明前，去除可执行字段和仅用于展示的字段。 */
export function toToolDeclaration(tool: Tool): Tool {
	return {
		name: tool.name,
		description: tool.description,
		parameters: JSON.parse(JSON.stringify(tool.parameters)) as Tool["parameters"],
		...(tool.constrainedSampling === undefined ? {} : { constrainedSampling: tool.constrainedSampling }),
	};
}

/**
 * 判断两个工具向模型声明的接口是否相同。
 * 先用 {@link toToolDeclaration} 规范化双方。
 * JSON 往返转换会丢弃 TypeBox 不可枚举的类型标记等模式元数据及 `undefined` 字段，并按相同键顺序构造对象，
 * 因而可直接比较序列化后的声明。
 * 这样在兼容浏览器的包中无需引入深度比较依赖。
 */
export function declarationsEqual(left: Tool, right: Tool): boolean {
	return JSON.stringify(toToolDeclaration(left)) === JSON.stringify(toToolDeclaration(right));
}

export interface ToolStateChanges {
	toolsAdded: Tool[];
	toolsRemoved: ToolReference[];
}

/** 比较两个完整工具集。定义变更视作先移除再添加。 */
export function getToolStateChanges(previous: readonly Tool[], current: readonly Tool[]): ToolStateChanges {
	const previousTools = new Map(previous.map((tool) => [tool.name, tool]));
	const currentTools = new Map(current.map((tool) => [tool.name, tool]));
	return {
		toolsAdded: current
			.filter((tool) => {
				const previousTool = previousTools.get(tool.name);
				return previousTool === undefined || !declarationsEqual(previousTool, tool);
			})
			.map(toToolDeclaration),
		toolsRemoved: previous
			.filter((tool) => {
				const currentTool = currentTools.get(tool.name);
				return currentTool === undefined || !declarationsEqual(tool, currentTool);
			})
			.map((tool) => ({ name: tool.name })),
	};
}

/** 按首次声明顺序列出会话记录中工具状态引用过的全部定义。 */
export function getDeclaredTools(messages: TranscriptMessages): Tool[] {
	const definitions = new Map<string, Tool>();
	for (const message of messages) {
		if (!isSystemMessage(message)) continue;
		for (const tool of message.toolsAdded ?? []) definitions.set(tool.name, tool);
	}
	return [...definitions.values()];
}

/**
 * 检查同名工具是否曾声明不同定义。若传输层只能按名称引用已声明的工具，就无法回放此类历史。
 * @deprecated 内置传输方式均不再需要它，Anthropic 已可通过内联 `tool_definition` 块表达重定义。暂时保留以兼容原 API，后续版本将移除。
 */
export function hasToolRedefinitions(messages: TranscriptMessages): boolean {
	const declared = new Map<string, Tool>();
	for (const message of messages) {
		if (!isSystemMessage(message)) continue;
		for (const tool of message.toolsAdded ?? []) {
			const previous = declared.get(tool.name);
			if (previous !== undefined && !declarationsEqual(previous, tool)) return true;
			declared.set(tool.name, tool);
		}
	}
	return false;
}

/** 判断工具历史中是否有移除或同名重声明，只有添加能力的传输层无法回放这类操作。 */
export function hasNonAdditiveToolChanges(messages: TranscriptMessages): boolean {
	return findLastNonAdditiveToolChange(messages.filter(isSystemMessage)) >= 0;
}

/** 最后一条包含移除或同名重声明的系统消息的索引，没有则为 -1。 */
function findLastNonAdditiveToolChange(systemMessages: readonly SystemMessage[]): number {
	// 曾经声明过的名称即使已被移除，再次声明时也算重声明。实测 Kimi K3 会忽略后来重新声明的已移除工具（2026 年 10 月验证）。
	const declared = new Set<string>();
	let last = -1;
	for (let index = 0; index < systemMessages.length; index++) {
		const message = systemMessages[index];
		if ((message.toolsRemoved?.length ?? 0) > 0) last = index;
		for (const tool of message.toolsAdded ?? []) {
			if (declared.has(tool.name)) last = index;
			declared.add(tool.name);
		}
	}
	return last;
}

/**
 * 传输层在首次请求之后表达工具变更的方式。
 * - none：只使用顶层工具列表，始终包含当前工具。
 * - additions：后续消息仅允许新增，不允许移除或重定义。
 * - changes：所有工具（包括初始工具）均在对应消息中声明。同名新定义替换旧定义。协议无法直接表示移除，传输层用文本告知移除，原工具声明仍保留。
 */
export type TranscriptToolSupport = "none" | "additions" | "changes";

export interface TranscriptTools {
	/** 在请求顶层字段中发送的工具。 */
	requestTools: Tool[];
	/** `requestTools` 已涵盖工具变更的开头连续系统消息数。其后的系统消息在各自位置声明工具变更。 */
	foldedSystemMessages: number;
}

/**
 * 在请求顶层字段和会话原位置之间分配工具声明。
 * - changes：顶层列表留空，含首条消息在内的每条系统消息均原地声明工具。原地声明只能替换之前的原地声明，不能覆盖顶层声明。
 * - additions：原位置无法表达移除或重定义。顶层列表使用最后一次此类操作后的工具集，保留后续添加的位置。这样只在移除时使缓存前缀失效，之后每次添加都可复用前缀。
 * - none：顶层列表即当前工具集。
 */
export function resolveTranscriptTools(messages: TranscriptMessages, support: TranscriptToolSupport): TranscriptTools {
	const systemMessages = messages.filter(isSystemMessage);
	if (support === "none") {
		return { requestTools: getCurrentTools(systemMessages), foldedSystemMessages: systemMessages.length };
	}
	if (support === "changes") return { requestTools: [], foldedSystemMessages: 0 };
	const folded = Math.max(
		getInitialSystemMessage(messages) ? 1 : 0,
		findLastNonAdditiveToolChange(systemMessages) + 1,
	);
	return { requestTools: getCurrentTools(systemMessages.slice(0, folded)), foldedSystemMessages: folded };
}
