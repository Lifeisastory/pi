// 在发给提供商前规范化历史消息，使工具调用与结果成对出现，避免跨模型复用无效的推理签名。

import type {
	Api,
	AssistantMessage,
	ImageContent,
	Message,
	Model,
	TextContent,
	ToolCall,
	ToolResultMessage,
} from "../types.ts";

const NON_VISION_USER_IMAGE_PLACEHOLDER = "(image omitted: model does not support images)";
const NON_VISION_TOOL_IMAGE_PLACEHOLDER = "(tool image omitted: model does not support images)";
const ERROR_TOOL_IMAGE_PLACEHOLDER = "(image attached after the tool results)";

/** 将错误工具结果拆为纯文本结果和随后发送的图片。 */
export interface SplitErrorToolResult {
	/** 用说明文字替换每组连续图片后的结果内容。 */
	content: TextContent[];
	/** 放在 `images` 前方、标明工具调用的说明文字。 */
	caption: string;
	images: ImageContent[];
}

/**
 * Anthropic 和 Bedrock 上的 Claude 不允许错误工具结果中含图片（#10794）。将拆出的文本用作工具结果，
 * 在同一条用户消息的全部工具结果后发送说明和图片。无需拆分时返回 undefined。
 */
export function splitErrorToolResultImages(msg: ToolResultMessage): SplitErrorToolResult | undefined {
	if (!msg.isError) return undefined;
	const images = msg.content.filter((block): block is ImageContent => block.type === "image");
	if (images.length === 0) return undefined;
	return {
		content: replaceImagesWithPlaceholder(msg.content, ERROR_TOOL_IMAGE_PLACEHOLDER),
		caption: `Images from the error result of tool call ${msg.toolCallId} (${msg.toolName}):`,
		images,
	};
}

function replaceImagesWithPlaceholder(content: (TextContent | ImageContent)[], placeholder: string): TextContent[] {
	const result: TextContent[] = [];
	let previousWasPlaceholder = false;

	for (const block of content) {
		if (block.type === "image") {
			if (!previousWasPlaceholder) {
				result.push({ type: "text", text: placeholder });
			}
			previousWasPlaceholder = true;
			continue;
		}

		result.push(block);
		previousWasPlaceholder = block.text === placeholder;
	}

	return result;
}

function downgradeUnsupportedImages<TApi extends Api>(messages: Message[], model: Model<TApi>): Message[] {
	if (model.input.includes("image")) {
		return messages;
	}

	return messages.map((msg) => {
		if (msg.role === "user" && Array.isArray(msg.content)) {
			return {
				...msg,
				content: replaceImagesWithPlaceholder(msg.content, NON_VISION_USER_IMAGE_PLACEHOLDER),
			};
		}

		if (msg.role === "toolResult") {
			return {
				...msg,
				content: replaceImagesWithPlaceholder(msg.content, NON_VISION_TOOL_IMAGE_PLACEHOLDER),
			};
		}

		return msg;
	});
}

/**
 * 规范化工具调用 ID 以便跨提供商回放。OpenAI Responses 生成的 ID 可能超过 450 个字符并含竖线等特殊字符，
 * Anthropic 只接受满足 ^[a-zA-Z0-9_-]+$ 且最长 64 个字符的 ID。
 */
export function transformMessages<TApi extends Api>(
	messages: Message[],
	model: Model<TApi>,
	normalizeToolCallId?: (id: string, model: Model<TApi>, source: AssistantMessage) => string,
): Message[] {
	// 建立原工具调用 ID 到规范化 ID 的映射。
	const toolCallIdMap = new Map<string, string>();
	// 规范化无类型约束的调用方（自定义工具、手写历史、旧会话文件）传入的 null 或 undefined 内容，确保下游可依赖类型约定。
	const normalizedMessages = messages.map((msg) => (msg.content == null ? { ...msg, content: [] } : msg));
	const imageAwareMessages = downgradeUnsupportedImages(normalizedMessages, model);

	// 第一遍转换消息，处理不支持的图片、思考块和工具调用 ID。
	const transformed = imageAwareMessages.map((msg) => {
		// 系统消息和用户消息原样传递。
		if (msg.role === "system" || msg.role === "user") {
			return msg;
		}

		// 若已有映射，用规范化的 toolCallId 更新 toolResult 消息。
		if (msg.role === "toolResult") {
			const normalizedId = toolCallIdMap.get(msg.toolCallId);
			if (normalizedId && normalizedId !== msg.toolCallId) {
				return { ...msg, toolCallId: normalizedId };
			}
			return msg;
		}

		// 检查助手消息是否需要转换。
		if (msg.role === "assistant") {
			const assistantMsg = msg as AssistantMessage;
			const isSameModel =
				assistantMsg.provider === model.provider &&
				assistantMsg.api === model.api &&
				assistantMsg.model === model.id;

			const transformedContent = assistantMsg.content.flatMap((block) => {
				if (block.type === "thinking") {
					// 丢弃其他模型的思考块。签名和加密推理只对生成它们的模型有效，作为纯文本发送会让新模型误以为它们属于公开回复。
					if (!isSameModel) return [];
					// 即使思考文本为空（如 OpenAI 的加密推理），仍保留脱敏块和带签名的块以供回放。
					if (block.redacted || block.thinkingSignature) return block;
					if (!block.thinking || block.thinking.trim() === "") return [];
					return block;
				}

				if (block.type === "text") {
					if (isSameModel) return block;
					return {
						type: "text" as const,
						text: block.text,
					};
				}

				if (block.type === "toolCall") {
					const toolCall = block as ToolCall;
					let normalizedToolCall: ToolCall = toolCall;

					if (!isSameModel && toolCall.thoughtSignature) {
						normalizedToolCall = { ...toolCall };
						delete (normalizedToolCall as { thoughtSignature?: string }).thoughtSignature;
					}

					if (!isSameModel && normalizeToolCallId) {
						const normalizedId = normalizeToolCallId(toolCall.id, model, assistantMsg);
						if (normalizedId !== toolCall.id) {
							toolCallIdMap.set(toolCall.id, normalizedId);
							normalizedToolCall = { ...normalizedToolCall, id: normalizedId };
						}
					}

					return normalizedToolCall;
				}

				return block;
			});

			return {
				...assistantMsg,
				content: transformedContent,
			};
		}
		return msg;
	});

	// 第二遍为缺少结果的工具调用补空结果，既保留思考签名又满足 API 的配对要求。
	const result: Message[] = [];
	let pendingToolCalls: ToolCall[] = [];
	let existingToolResultIds = new Set<string>();
	// 系统消息不影响工具调用配对。出现在调用与结果之间的系统消息延后到所有结果（包括补出的结果）之后发出，避免为稍后才收到结果的调用重复补齐。
	const heldSystemMessages: Message[] = [];
	const closePendingToolCalls = () => {
		if (pendingToolCalls.length > 0) {
			for (const tc of pendingToolCalls) {
				if (!existingToolResultIds.has(tc.id)) {
					result.push({
						role: "toolResult",
						toolCallId: tc.id,
						toolName: tc.name,
						content: [{ type: "text", text: "No result provided" }],
						isError: true,
						timestamp: Date.now(),
					} as ToolResultMessage);
				}
			}
			pendingToolCalls = [];
			existingToolResultIds = new Set();
		}
		result.push(...heldSystemMessages);
		heldSystemMessages.length = 0;
	};

	for (let i = 0; i < transformed.length; i++) {
		const msg = transformed[i];

		if (msg.role === "assistant") {
			// 为上一条助手消息中尚未配对的工具调用补齐结果。
			closePendingToolCalls();

			// 跳过出错或中断的助手消息。此类轮次可能只有推理而无正文，或工具调用尚未完成。
			// 回放可能触发 OpenAI 等服务端的配对错误，应从最近的有效状态重试。
			const assistantMsg = msg as AssistantMessage;
			if (assistantMsg.stopReason === "error" || assistantMsg.stopReason === "aborted") {
				continue;
			}

			// 记录本条助手消息中的工具调用。
			const toolCalls = assistantMsg.content.filter((b) => b.type === "toolCall") as ToolCall[];
			if (toolCalls.length > 0) {
				pendingToolCalls = toolCalls;
				existingToolResultIds = new Set();
			}

			result.push(msg);
		} else if (msg.role === "toolResult") {
			existingToolResultIds.add(msg.toolCallId);
			result.push(msg);
		} else if (msg.role === "system") {
			if (pendingToolCalls.length > 0) {
				heldSystemMessages.push(msg);
			} else {
				result.push(msg);
			}
		} else if (msg.role === "user") {
			// 新一轮用户消息打断了工具处理，为尚未配对的调用补齐结果。
			closePendingToolCalls();
			result.push(msg);
		} else {
			result.push(msg);
		}
	}

	// 对话结束时仍有调用缺少结果，则在此补齐。
	closePendingToolCalls();

	return result;
}
