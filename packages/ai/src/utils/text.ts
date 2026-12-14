import type { ImageContent, SystemMessage, TextContent, ThinkingContent, ToolCall } from "../types.ts";

type Content = TextContent | ImageContent | ThinkingContent | ToolCall;

/** 从消息内容中提取并拼接文本。 */
export function contentText(content: string | readonly Content[], separator = "\n"): string {
	if (typeof content === "string") return content;
	return content
		.filter((block) => block.type === "text")
		.map((block) => block.text)
		.join(separator);
}

/** 以正文在前、各段落在后的顺序将系统消息渲染为完整提示词。 */
export function getSystemMessageText(message: SystemMessage): string {
	const parts = [contentText(message.content)];
	for (const text of Object.values(message.sections ?? {})) {
		if (text !== null) parts.push(text);
	}
	return parts.filter((part) => part.length > 0).join("\n\n");
}

/**
 * 为支持对话中途插入系统消息的 API 渲染后续系统消息。
 * 按段落名标示变更，便于模型与初始提示词对应。此格式仅在请求时生成，可能随版本变化。
 */
export function renderSystemMessageUpdate(message: SystemMessage): string {
	const parts: string[] = [];
	const text = contentText(message.content);
	if (text.length > 0) parts.push(text);
	for (const [name, value] of Object.entries(message.sections ?? {})) {
		parts.push(
			value === null
				? `Removed system prompt section "${name}".`
				: `Updated system prompt section "${name}":\n\n${value}`,
		);
	}
	return parts.join("\n\n");
}

/**
 * 让 `text.slice(start, end)` 成为独立字符串。V8 对长度至少为 13 的切片使用视图，
 * 导致原始字符串在切片存活期间一直无法释放。
 * 例如从数 MB 的响应正文中截取 500 个字符的错误消息，仍会保留整个正文。先追加一个字符再切掉，可让 V8 只复制截取的部分。
 */
export function ownedSlice(text: string, start: number, end = text.length): string {
	return `${text.slice(start, end)} `.slice(0, -1);
}
