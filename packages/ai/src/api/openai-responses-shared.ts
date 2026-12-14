// 转换 Responses 输入项和输出事件。回放时保留工具配对和推理顺序，接收时按输出槽组装内容块。

import type OpenAI from "openai";
import type {
	Tool as OpenAITool,
	Response,
	ResponseConfigurationUpdateItemParam,
	ResponseCreateParamsStreaming,
	ResponseInput,
	ResponseInputContent,
	ResponseInputImage,
	ResponseInputItem,
	ResponseInputText,
	ResponseOutputItem,
	ResponseOutputMessage,
	ResponseReasoningItem,
	ResponseStreamEvent,
	ResponseToolSearchOutputItemParam,
} from "openai/resources/responses/responses.js";
import { calculateCost } from "../models.ts";
import type {
	Api,
	AssistantMessage,
	ImageContent,
	Model,
	StopReason,
	StreamOptions,
	SystemMessage,
	TextContent,
	TextSignatureV1,
	ThinkingContent,
	Tool,
	ToolCall,
	TranscriptContext,
	Usage,
} from "../types.ts";
import { appendAssistantMessageDiagnostic } from "../utils/diagnostics.ts";
import type { AssistantMessageEventStream } from "../utils/event-stream.ts";
import { shortHash } from "../utils/hash.ts";
import { sanitizeSurrogates } from "../utils/sanitize-unicode.ts";
import { ToolCallArgumentsStream } from "../utils/streaming-json.ts";
import { getSystemMessageText, renderSystemMessageUpdate } from "../utils/text.ts";
import { resolveTranscript, resolveTranscriptTools, type TranscriptToolSupport } from "../utils/transcript.ts";
import {
	appendGrammarToolInputJsonDelta,
	closeGrammarToolInputJson,
	type GrammarToolInputJsonBuffer,
	getGrammarToolInput,
	getJsonSchemaToolParameters,
	resolveGrammarConstrainedSampling,
	resolveJsonSchemaStrictSampling,
} from "./constrained-sampling.ts";
import { transformMessages } from "./transform-messages.ts";

// 辅助函数

function encodeTextSignatureV1(id: string, phase?: TextSignatureV1["phase"]): string {
	const payload: TextSignatureV1 = { v: 1, id };
	if (phase) payload.phase = phase;
	return JSON.stringify(payload);
}

function parseTextSignature(
	signature: string | undefined,
): { id: string; phase?: TextSignatureV1["phase"] } | undefined {
	if (!signature) return undefined;
	if (signature.startsWith("{")) {
		try {
			const parsed = JSON.parse(signature) as Partial<TextSignatureV1>;
			if (parsed.v === 1 && typeof parsed.id === "string") {
				if (parsed.phase === "commentary" || parsed.phase === "final_answer") {
					return { id: parsed.id, phase: parsed.phase };
				}
				return { id: parsed.id };
			}
		} catch {
			// 继续按旧版纯字符串格式处理。
		}
	}
	return { id: signature };
}

type ToolResultOutputContent = Array<ResponseInputText | ResponseInputImage>;

function convertToolResultOutput<TApi extends Api>(
	model: Model<TApi>,
	content: readonly (TextContent | ImageContent)[],
): string | ToolResultOutputContent {
	const textResult = content
		.filter((c): c is TextContent => c.type === "text")
		.map((c) => c.text)
		.join("\n");
	const images = content.filter((c): c is ImageContent => c.type === "image");
	const hasText = textResult.trim().length > 0;

	if (images.length === 0 || !model.input.includes("image")) {
		return sanitizeSurrogates(hasText ? textResult : images.length > 0 ? "(see attached image)" : "(no tool output)");
	}

	const output: ToolResultOutputContent = [];
	if (hasText) {
		output.push({ type: "input_text", text: sanitizeSurrogates(textResult) });
	}
	for (const image of images) {
		output.push({
			type: "input_image",
			detail: "auto",
			image_url: `data:${image.mimeType};base64,${image.data}`,
		});
	}
	return output;
}

export interface OpenAIResponsesStreamOptions {
	onProviderStreamEvent?: StreamOptions["onProviderStreamEvent"];
	serviceTier?: ResponseCreateParamsStreaming["service_tier"];
	grammarToolInputProperties?: ReadonlyMap<string, string>;
	resolveServiceTier?: (
		responseServiceTier: ResponseCreateParamsStreaming["service_tier"] | undefined,
		requestServiceTier: ResponseCreateParamsStreaming["service_tier"] | undefined,
	) => ResponseCreateParamsStreaming["service_tier"] | undefined;
	applyServiceTierPricing?: (
		usage: Usage,
		serviceTier: ResponseCreateParamsStreaming["service_tier"] | undefined,
	) => void;
}

export interface ConvertResponsesMessagesOptions {
	grammarToolInputProperties?: ReadonlyMap<string, string>;
	/** 后续系统消息是否按原位置发送。否则折叠至开头的提示词。 */
	supportsMidConvoSystemMessages?: boolean;
	supportsAdditionalTools?: boolean;
	supportsToolSearch?: boolean;
	toolOptions?: ConvertResponsesToolsOptions;
	/**
	 * 当前回复的推理强度。设置后使用 configuration_update 输入项，
	 * 避免不断修改 reasoning.effort 使提示词缓存失效。
	 * 每项设置从该位置开始生效。历史回复前插入其 `providerThinkingLevel`，输入末尾插入当前强度，从而保持历史输入不变。
	 * OpenAI 文档只说明可在用户消息前插入。2026 年 10 月实测 gpt-6-luna 在工具结果后也接受，且对下一条回复生效。
	 */
	configurationUpdateEffort?: string;
}

export interface ConvertResponsesToolsOptions {
	strict?: boolean | null;
	supportsStrictMode?: boolean;
	supportsOpenAIGrammarTools?: boolean;
	toolSearchResult?: boolean;
}

// 消息转换

/**
 * Responses 传输层表达工具变更的方式。`additional_tools` 逐项累积，可添加工具或覆盖先前同名定义，
 * 但无法替换顶层工具或移除任何工具（2026 年 10 月用严格模式在 OpenAI、Codex 和 Copilot 后端验证）。
 * 因此沿用 Codex 的做法，从输入开头起统一通过 `additional_tools` 声明工具，以文本告知移除操作。
 * 模拟工具搜索只能添加工具。若不支持对话中途的系统消息，则没有可定位变更的位置。
 */
export function getResponsesToolSupport(options: {
	supportsMidConvoSystemMessages?: boolean;
	supportsAdditionalTools?: boolean;
	supportsToolSearch?: boolean;
}): TranscriptToolSupport {
	if (options.supportsMidConvoSystemMessages && options.supportsAdditionalTools) return "changes";
	return options.supportsToolSearch ? "additions" : "none";
}

/**
 * 除首项外，在每个 additional_tools 前附上此提示。否则一旦声明移除，模型可能把最新批次误认为完整工具集。
 * Codex 对增量工具也作相同提示。
 * 重申仍不可用的工具，可防止较小模型（gpt-5.6-luna、gpt-6-luna）在加载后续工具后再次调用它们（2026 年 10 月验证）。
 */
function renderIncrementalToolsNotice(unavailable: ReadonlySet<string>): string {
	const notice =
		"This is an incremental tools update. Previously declared tools remain available unless explicitly marked unavailable. A tool declared again here is available again, and its latest definition replaces the earlier one.";
	return unavailable.size > 0 ? `${notice}\nStill unavailable: ${[...unavailable].join(", ")}.` : notice;
}

function renderToolRemovalNotice(names: readonly string[]): string {
	return `The following tools are no longer available. Do not call them:\n${names.map((name) => `- ${name}`).join("\n")}`;
}

/** 生成回放用的输入项，供 Codex WebSocket 续接等场景使用。构建请求请用 `prepareResponsesPrompt`。 */
export function convertResponsesMessages<TApi extends Api>(
	model: Model<TApi>,
	context: TranscriptContext,
	allowedToolCallProviders: ReadonlySet<string>,
	options?: ConvertResponsesMessagesOptions,
): ResponseInput {
	return renderResponsesTranscript(model, context, allowedToolCallProviders, options).input;
}

/** 将会话记录中的声明和推理强度变更一致地放入输入项及请求顶层字段。 */
export function prepareResponsesPrompt<TApi extends Api>(
	model: Model<TApi>,
	context: TranscriptContext,
	allowedToolCallProviders: ReadonlySet<string>,
	options?: ConvertResponsesMessagesOptions & { effortBaseline?: "initial" },
) {
	const { input, requestTools, requestEffortBaseline } = renderResponsesTranscript(
		model,
		context,
		allowedToolCallProviders,
		options,
	);
	return { input, requestTools: convertResponsesTools(requestTools, options?.toolOptions), requestEffortBaseline };
}

function renderResponsesTranscript<TApi extends Api>(
	model: Model<TApi>,
	context: TranscriptContext,
	allowedToolCallProviders: ReadonlySet<string>,
	options?: ConvertResponsesMessagesOptions & { effortBaseline?: "initial" },
) {
	const normalizedContext = resolveTranscript(context, options?.supportsMidConvoSystemMessages);
	const messages: ResponseInput = [];

	const normalizeIdPart = (part: string): string => {
		const sanitized = part.replace(/[^a-zA-Z0-9_-]/g, "_");
		const normalized = sanitized.length > 64 ? sanitized.slice(0, 64) : sanitized;
		return normalized.replace(/_+$/, "");
	};

	const buildForeignResponsesItemId = (itemId: string): string => {
		const normalized = `fc_${shortHash(itemId)}`;
		return normalized.length > 64 ? normalized.slice(0, 64) : normalized;
	};

	const normalizeToolCallId = (id: string, _targetModel: Model<TApi>, source: AssistantMessage): string => {
		if (!allowedToolCallProviders.has(model.provider)) return normalizeIdPart(id);
		if (!id.includes("|")) return normalizeIdPart(id);
		const [callId, itemId] = id.split("|");
		const normalizedCallId = normalizeIdPart(callId);
		const isForeignToolCall = source.provider !== model.provider || source.api !== model.api;
		let normalizedItemId = isForeignToolCall ? buildForeignResponsesItemId(itemId) : normalizeIdPart(itemId);
		// OpenAI Responses API 要求此项的 ID 以 fc 开头。
		if (!normalizedItemId.startsWith("fc_")) {
			normalizedItemId = normalizeIdPart(`fc_${normalizedItemId}`);
		}
		return `${normalizedCallId}|${normalizedItemId}`;
	};

	const transformedMessages = transformMessages(normalizedContext.messages, model, normalizeToolCallId);
	const toolSupport = getResponsesToolSupport(options ?? {});
	const transcriptTools = resolveTranscriptTools(normalizedContext.messages, toolSupport);
	let declaredAdditionalTools = false;
	/** 已声明移除且此后尚未重新声明的工具。 */
	const unavailableTools = new Set<string>();
	const appendSystemToolAdditions = (message: SystemMessage, seed: string): void => {
		const tools = message.toolsAdded ?? [];
		for (const tool of tools) unavailableTools.delete(tool.name);
		if (tools.length === 0) return;
		if (toolSupport === "changes") {
			if (declaredAdditionalTools) {
				messages.push({ role: instructionRole, content: renderIncrementalToolsNotice(unavailableTools) });
			}
			declaredAdditionalTools = true;
			messages.push({
				type: "additional_tools",
				role: "developer",
				tools: convertResponsesTools(tools, options?.toolOptions),
			} satisfies ResponseInputItem);
			return;
		}
		if (toolSupport !== "additions") return;
		const names = tools.map((tool) => tool.name);
		const callId = `pi_tool_load_${shortHash(`${seed}:${names.join(",")}`)}`;
		messages.push({
			type: "tool_search_call",
			call_id: callId,
			execution: "client",
			status: "completed",
			arguments: { query: names.join(" "), limit: names.length },
		} satisfies ResponseInputItem);
		messages.push({
			type: "tool_search_output",
			call_id: callId,
			execution: "client",
			status: "completed",
			tools: convertResponsesTools(tools, { ...options?.toolOptions, toolSearchResult: true }),
		} satisfies ResponseToolSearchOutputItemParam);
	};
	let requestEffortBaseline: string | undefined;
	let previousEffort: string | undefined;
	const pushConfigurationUpdate = (effort: string): void => {
		if (options?.effortBaseline === "initial") {
			if (previousEffort === effort) return;
			previousEffort = effort;
			if (requestEffortBaseline === undefined) {
				requestEffortBaseline = effort;
				return;
			}
		}
		messages.push({
			type: "configuration_update",
			reasoning: { effort: effort as NonNullable<ResponseConfigurationUpdateItemParam.Reasoning["effort"]> },
		} satisfies ResponseConfigurationUpdateItemParam);
	};
	const compat = model.compat as { supportsDeveloperRole?: boolean } | undefined;
	const instructionRole = model.reasoning && compat?.supportsDeveloperRole !== false ? "developer" : "system";

	let msgIndex = 0;
	let sourceIndex = 0;
	let systemIndex = 0;
	for (const msg of transformedMessages) {
		const isLeadingSystemMessage = sourceIndex++ === 0 && msg.role === "system";
		if (msg.role === "system") {
			// transformMessages 保留系统消息的顺序，使其位置与会话记录一致。
			const anchorsToolChanges = systemIndex++ >= transcriptTools.foldedSystemMessages;
			if (anchorsToolChanges) appendSystemToolAdditions(msg, `system:${msgIndex}`);
			const parts = [isLeadingSystemMessage ? getSystemMessageText(msg) : renderSystemMessageUpdate(msg)];
			if (anchorsToolChanges) {
				// 重新定义等价于移除后添加同名工具，只需明确告知真正移除的工具。
				const added = new Set((msg.toolsAdded ?? []).map((tool) => tool.name));
				const removed = (msg.toolsRemoved ?? []).map((tool) => tool.name).filter((name) => !added.has(name));
				if (removed.length > 0) parts.push(renderToolRemovalNotice(removed));
				// 在本消息添加工具后记录，新增提示先于本次移除提示。
				for (const name of removed) unavailableTools.add(name);
			}
			const text = parts.filter((part) => part.length > 0).join("\n\n");
			if (text.length > 0) {
				messages.push({ role: instructionRole, content: sanitizeSurrogates(text) });
			}
		} else if (msg.role === "user") {
			if (typeof msg.content === "string") {
				messages.push({
					role: "user",
					content: [{ type: "input_text", text: sanitizeSurrogates(msg.content) }],
				});
			} else {
				const content: ResponseInputContent[] = msg.content.map((item): ResponseInputContent => {
					if (item.type === "text") {
						return {
							type: "input_text",
							text: sanitizeSurrogates(item.text),
						} satisfies ResponseInputText;
					}
					return {
						type: "input_image",
						detail: "auto",
						image_url: `data:${item.mimeType};base64,${item.data}`,
					} satisfies ResponseInputImage;
				});
				if (content.length === 0) continue;
				messages.push({
					role: "user",
					content,
				});
			}
		} else if (msg.role === "assistant") {
			const output: ResponseInput = [];
			const assistantMsg = msg as AssistantMessage;
			const isSameProviderAndApi = assistantMsg.provider === model.provider && assistantMsg.api === model.api;
			const isSameModel = isSameProviderAndApi && assistantMsg.model === model.id;
			const isDifferentModel = isSameProviderAndApi && assistantMsg.model !== model.id;
			let textBlockIndex = 0;

			for (const block of msg.content) {
				if (block.type === "thinking") {
					if (block.thinkingSignature) {
						const reasoningItem = JSON.parse(block.thinkingSignature) as ResponseReasoningItem;
						output.push(reasoningItem);
					}
				} else if (block.type === "text") {
					const textBlock = block as TextContent;
					const parsedSignature = parseTextSignature(textBlock.textSignature);
					const fallbackMessageId =
						textBlockIndex === 0 ? `msg_pi_${msgIndex}` : `msg_pi_${msgIndex}_${textBlockIndex}`;
					textBlockIndex++;
					// OpenAI 限制 ID 最长 64 个字符。
					let msgId = parsedSignature?.id;
					if (!msgId) {
						msgId = fallbackMessageId;
					} else if (msgId.length > 64) {
						msgId = `msg_${shortHash(msgId)}`;
					}
					output.push({
						type: "message",
						role: "assistant",
						content: [{ type: "output_text", text: sanitizeSurrogates(textBlock.text), annotations: [] }],
						status: "completed",
						id: msgId,
						phase: parsedSignature?.phase,
					} satisfies ResponseOutputMessage);
				} else if (block.type === "toolCall") {
					const toolCall = block as ToolCall;
					const [callId, itemIdRaw] = toolCall.id.split("|");
					const customInputProperty = options?.grammarToolInputProperties?.get(toolCall.name);
					let itemId: string | undefined = itemIdRaw;

					// 其他模型的消息省略 ID，避免触发 OpenAI 对 rs_xxx 推理项与其他条目的配对校验，做法与跨提供商回放一致。
					// 回放条目类型与 ID 不匹配时也要丢弃 ID。function_call 要求 fc_*，
					// custom_tool_call 要求 ctc_*。外部调用 ID 会规范化为 fc_*，语法工具支持差异也可能使调用类型改变。
					const itemIdPrefix = customInputProperty === undefined ? "fc_" : "ctc_";
					if (isDifferentModel || !itemId?.startsWith(itemIdPrefix)) {
						itemId = undefined;
					}

					// OpenAI 返回工具调用时标记为 completed，回放时也要保留。
					// Codex WebSocket 连接期间服务端会保留上次响应，后续推理基于带该状态的调用。
					// 空闲 5 分钟断开后，Pi 会重发完整历史。缺少状态会导致前缀不匹配，
					// GPT-6.2 起会丢弃该调用后的推理（prefix_mismatch，#12367）。
					// 未完成工具调用的流会失败，失败消息不会回放，所以始终使用 completed。SDK 只在返回的自定义工具调用上声明 status，
					// 输入端也接受它，因此通过展开语法传入。
					const replayedCall = {
						id: itemId,
						call_id: callId,
						name: toolCall.name,
						status: "completed" as const,
						...(isSameModel && toolCall.namespace !== undefined ? { namespace: toolCall.namespace } : {}),
					};
					if (customInputProperty !== undefined) {
						output.push({
							type: "custom_tool_call",
							...replayedCall,
							input: sanitizeSurrogates(
								getGrammarToolInput(toolCall.name, toolCall.arguments, customInputProperty),
							),
						});
					} else {
						output.push({
							type: "function_call",
							...replayedCall,
							arguments: JSON.stringify(toolCall.arguments),
						});
					}
				}
			}
			if (output.length === 0) continue;
			if (
				options?.configurationUpdateEffort !== undefined &&
				isSameModel &&
				msg.providerThinkingLevel !== undefined
			) {
				pushConfigurationUpdate(msg.providerThinkingLevel);
			}
			messages.push(...output);
		} else if (msg.role === "toolResult") {
			const [callId] = msg.toolCallId.split("|");
			const output = convertToolResultOutput(model, msg.content);

			if (options?.grammarToolInputProperties?.has(msg.toolName)) {
				messages.push({
					type: "custom_tool_call_output",
					call_id: callId,
					output,
				});
			} else {
				messages.push({
					type: "function_call_output",
					call_id: callId,
					output,
				});
			}
		}
		if (!isLeadingSystemMessage) msgIndex++;
	}
	if (options?.configurationUpdateEffort !== undefined) pushConfigurationUpdate(options.configurationUpdateEffort);

	return { input: messages, requestTools: transcriptTools.requestTools, requestEffortBaseline };
}

// 工具转换

export function convertResponsesTools(tools: readonly Tool[], options?: ConvertResponsesToolsOptions): OpenAITool[] {
	const defaultStrict = options?.strict === undefined ? false : options.strict;
	const supportsStrictMode = options?.supportsStrictMode ?? true;
	const supportsOpenAIGrammarTools = options?.supportsOpenAIGrammarTools ?? false;

	return tools.map((tool) => {
		const grammar = resolveGrammarConstrainedSampling(tool, supportsOpenAIGrammarTools);
		if (grammar) {
			return {
				type: "custom",
				name: tool.name,
				description: tool.description,
				format: {
					type: "grammar",
					syntax: grammar.format,
					definition: grammar.definition,
				},
				...(options?.toolSearchResult ? { defer_loading: true } : {}),
			} satisfies OpenAITool;
		}

		const constrainedStrict = resolveJsonSchemaStrictSampling(tool, supportsStrictMode);
		const strict = constrainedStrict ?? defaultStrict;
		const functionTool: Omit<Extract<OpenAITool, { type: "function" }>, "strict"> & {
			strict?: Extract<OpenAITool, { type: "function" }>["strict"];
		} = {
			type: "function",
			name: tool.name,
			description: tool.description,
			parameters: getJsonSchemaToolParameters(tool, strict === true) as Record<string, unknown>,
			...(options?.toolSearchResult ? { defer_loading: true } : {}),
		};
		if (supportsStrictMode) {
			functionTool.strict = strict;
		}
		return functionTool as OpenAITool;
	});
}

// 流式响应处理

/** 函数调用的 JSON 参数或自定义语法工具的输入保存在对应输出槽内，避免流状态进入增量内容块。 */
type ToolCallInput =
	| { readonly kind: "json"; readonly arguments: ToolCallArgumentsStream }
	| {
			readonly kind: "custom";
			readonly property: string;
			readonly buffer: GrammarToolInputJsonBuffer;
			/** 输入项初始值的 JSON 文本，随首个增量发送。 */
			unsent: string;
	  };

type ResponsesOutputSlot =
	| { type: "thinking"; block: ThinkingContent; contentIndex: number }
	| { type: "text"; block: TextContent; contentIndex: number }
	| { type: "toolCall"; block: ToolCall; contentIndex: number; input: ToolCallInput };

type ToolCallOutputSlot = Extract<ResponsesOutputSlot, { type: "toolCall" }>;

export async function processResponsesStream<TApi extends Api>(
	openaiStream: AsyncIterable<ResponseStreamEvent>,
	output: AssistantMessage,
	stream: AssistantMessageEventStream,
	model: Model<TApi>,
	options?: OpenAIResponsesStreamOptions,
): Promise<void> {
	let sawTerminalResponseEvent = false;
	const outputSlots = new Map<number, ResponsesOutputSlot>();
	// 尚未收到 output_item.done 的工具调用。
	const unfinishedToolCalls = new Set<ToolCall>();
	const reasoningBlocksById = new Map<string, ThinkingContent>();
	const applyMessagePhaseStopReason = (item: ResponseOutputItem): void => {
		if (item.type === "message" && item.phase === "final_answer") {
			output.stopReason = "stop";
		}
	};
	const getSlot = <TType extends ResponsesOutputSlot["type"]>(
		outputIndex: number,
		type: TType,
	): Extract<ResponsesOutputSlot, { type: TType }> | undefined => {
		const slot = outputSlots.get(outputIndex);
		return slot?.type === type ? (slot as Extract<ResponsesOutputSlot, { type: TType }>) : undefined;
	};
	const pushToolCallDelta = (slot: ToolCallOutputSlot, delta: string | undefined): void => {
		if (delta === undefined) return;
		stream.push({
			type: "toolcall_delta",
			contentIndex: slot.contentIndex,
			delta,
			partial: output,
		});
	};
	const createSlot = (outputIndex: number, item: ResponseOutputItem): ResponsesOutputSlot | undefined => {
		if (item.type === "reasoning") {
			const block: ThinkingContent = { type: "thinking", thinking: "" };
			output.content.push(block);
			const slot = {
				type: "thinking",
				block,
				contentIndex: output.content.length - 1,
			} satisfies ResponsesOutputSlot;
			outputSlots.set(outputIndex, slot);
			stream.push({ type: "thinking_start", contentIndex: slot.contentIndex, partial: output });
			return slot;
		}
		if (item.type === "message") {
			applyMessagePhaseStopReason(item);
			const block: TextContent = { type: "text", text: "" };
			output.content.push(block);
			const slot = { type: "text", block, contentIndex: output.content.length - 1 } satisfies ResponsesOutputSlot;
			outputSlots.set(outputIndex, slot);
			stream.push({ type: "text_start", contentIndex: slot.contentIndex, partial: output });
			return slot;
		}
		if (item.type === "function_call") {
			const args = new ToolCallArgumentsStream();
			const block: ToolCall = {
				type: "toolCall",
				id: `${item.call_id}|${item.id}`,
				name: item.name,
				arguments: item.arguments ? args.append(item.arguments) : {},
				...(item.namespace !== undefined ? { namespace: item.namespace } : {}),
			};
			output.content.push(block);
			unfinishedToolCalls.add(block);
			const slot = {
				type: "toolCall",
				block,
				contentIndex: output.content.length - 1,
				input: { kind: "json", arguments: args },
			} satisfies ResponsesOutputSlot;
			outputSlots.set(outputIndex, slot);
			stream.push({ type: "toolcall_start", contentIndex: slot.contentIndex, partial: output });
			return slot;
		}
		if (item.type === "custom_tool_call") {
			const inputProperty = options?.grammarToolInputProperties?.get(item.name) ?? "input";
			const input = item.input || "";
			const block: ToolCall = {
				type: "toolCall",
				id: `${item.call_id}|${item.id}`,
				name: item.name,
				arguments: { [inputProperty]: input },
				...(item.namespace !== undefined ? { namespace: item.namespace } : {}),
			};
			output.content.push(block);
			unfinishedToolCalls.add(block);
			const slot = {
				type: "toolCall",
				block,
				contentIndex: output.content.length - 1,
				input: customInput(inputProperty, input),
			} satisfies ResponsesOutputSlot;
			outputSlots.set(outputIndex, slot);
			stream.push({ type: "toolcall_start", contentIndex: slot.contentIndex, partial: output });
			return slot;
		}
		return undefined;
	};
	const getOrCreateSlot = (outputIndex: number, item: ResponseOutputItem): ResponsesOutputSlot | undefined => {
		return outputSlots.get(outputIndex) ?? createSlot(outputIndex, item);
	};
	// Azure OpenAI 可能仅在 response.completed.response.output 中提供 reasoning.encrypted_content，
	// 而在 response.output_item.done 中省略。
	// 用最终响应补全持久化推理签名，确保 store:false 时多轮回放无需服务端状态。
	// https://github.com/earendil-works/pi/issues/6409
	const backfillReasoningSignatures = (responseOutput: ResponseOutputItem[]): void => {
		for (const item of responseOutput) {
			if (item.type !== "reasoning" || !item.encrypted_content) continue;
			const block = reasoningBlocksById.get(item.id);
			if (!block?.thinkingSignature) continue;

			const storedItem = JSON.parse(block.thinkingSignature) as ResponseReasoningItem;
			if (storedItem.encrypted_content) continue;
			block.thinkingSignature = JSON.stringify({
				...storedItem,
				encrypted_content: item.encrypted_content,
			});
		}
	};
	const finalizeResponse = (
		response: Extract<ResponseStreamEvent, { type: "response.completed" | "response.incomplete" }>["response"],
	): void => {
		sawTerminalResponseEvent = true;
		backfillReasoningSignatures(response.output ?? []);
		appendReasoningRemovals(output, response.input_transformations);
		if (response?.id) {
			output.responseId = response.id;
		}
		if (response?.usage) {
			const inputDetails = response.usage.input_tokens_details as
				| { cached_tokens?: number; cache_write_tokens?: number }
				| undefined;
			const cachedTokens = inputDetails?.cached_tokens || 0;
			const cacheWriteTokens = inputDetails?.cache_write_tokens || 0;
			output.usage = {
				// OpenAI 的 input_tokens 包含缓存读取与写入量，两项都要扣除。
				input: Math.max(0, (response.usage.input_tokens || 0) - cachedTokens - cacheWriteTokens),
				output: response.usage.output_tokens || 0,
				cacheRead: cachedTokens,
				cacheWrite: cacheWriteTokens,
				reasoning: response.usage.output_tokens_details?.reasoning_tokens || 0,
				totalTokens: response.usage.total_tokens || 0,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			};
		}
		calculateCost(model, output.usage);
		if (options?.applyServiceTierPricing) {
			const serviceTier = options.resolveServiceTier
				? options.resolveServiceTier(response?.service_tier, options.serviceTier)
				: (response?.service_tier ?? options.serviceTier);
			options.applyServiceTierPricing(output.usage, serviceTier);
		}
		// 将状态映射为停止原因。未完成的响应保留提供商返回的具体原因，以区分超过输出上限和内容过滤。
		const status = response?.status;
		const incompleteDetails = response?.incomplete_details as { reason?: unknown } | null | undefined;
		const incompleteReason = typeof incompleteDetails?.reason === "string" ? incompleteDetails.reason : undefined;
		output.rawStopReason = incompleteReason ? `${status}.${incompleteReason}` : status;
		const mappedStop = mapStopReason(status, incompleteReason);
		output.stopReason = mappedStop.stopReason;
		if (mappedStop.errorMessage === undefined) delete output.errorMessage;
		else output.errorMessage = mappedStop.errorMessage;
		if (output.content.some((b) => b.type === "toolCall") && output.stopReason === "stop") {
			output.stopReason = "toolUse";
		}
	};

	for await (const event of openaiStream) {
		await options?.onProviderStreamEvent?.(event, model);
		if (event.type === "response.created") {
			output.responseId = event.response.id;
		} else if (event.type === "response.output_item.added") {
			createSlot(event.output_index, event.item);
		} else if (event.type === "response.reasoning_summary_text.delta") {
			const slot = getSlot(event.output_index, "thinking");
			if (!slot) continue;
			slot.block.thinking += event.delta;
			stream.push({
				type: "thinking_delta",
				contentIndex: slot.contentIndex,
				delta: event.delta,
				partial: output,
			});
		} else if (event.type === "response.reasoning_summary_part.done") {
			const slot = getSlot(event.output_index, "thinking");
			if (!slot) continue;
			slot.block.thinking += "\n\n";
			stream.push({
				type: "thinking_delta",
				contentIndex: slot.contentIndex,
				delta: "\n\n",
				partial: output,
			});
		} else if (event.type === "response.reasoning_text.delta") {
			const slot = getSlot(event.output_index, "thinking");
			if (!slot) continue;
			slot.block.thinking += event.delta;
			stream.push({
				type: "thinking_delta",
				contentIndex: slot.contentIndex,
				delta: event.delta,
				partial: output,
			});
		} else if (event.type === "response.output_text.delta") {
			const slot = getSlot(event.output_index, "text");
			if (!slot) continue;
			slot.block.text += event.delta;
			stream.push({
				type: "text_delta",
				contentIndex: slot.contentIndex,
				delta: event.delta,
				partial: output,
			});
		} else if (event.type === "response.refusal.delta") {
			const slot = getSlot(event.output_index, "text");
			if (!slot) continue;
			slot.block.text += event.delta;
			stream.push({
				type: "text_delta",
				contentIndex: slot.contentIndex,
				delta: event.delta,
				partial: output,
			});
		} else if (event.type === "response.function_call_arguments.delta") {
			const slot = getSlot(event.output_index, "toolCall");
			if (slot?.input.kind !== "json") continue;
			slot.block.arguments = slot.input.arguments.append(event.delta);
			pushToolCallDelta(slot, event.delta);
		} else if (event.type === "response.function_call_arguments.done") {
			const slot = getSlot(event.output_index, "toolCall");
			if (slot?.input.kind !== "json") continue;
			const replaced = slot.input.arguments.replace(event.arguments);
			slot.block.arguments = replaced.arguments;
			if (replaced.delta) pushToolCallDelta(slot, replaced.delta);
		} else if (event.type === "response.custom_tool_call_input.delta") {
			const slot = getSlot(event.output_index, "toolCall");
			if (slot?.input.kind !== "custom") continue;
			pushToolCallDelta(slot, appendCustomInput(slot.block, slot.input, event.delta));
		} else if (event.type === "response.custom_tool_call_input.done") {
			const slot = getSlot(event.output_index, "toolCall");
			if (slot?.input.kind !== "custom") continue;
			pushToolCallDelta(slot, closeCustomInput(slot.block, slot.input, event.input));
		} else if (event.type === "response.output_item.done") {
			const item = event.item;
			applyMessagePhaseStopReason(item);
			const slot = getOrCreateSlot(event.output_index, item);

			if (item.type === "reasoning" && slot?.type === "thinking") {
				const summaryText = item.summary?.map((s) => s.text).join("\n\n") || "";
				const contentText = item.content?.map((c) => c.text).join("\n\n") || "";
				slot.block.thinking = summaryText || contentText || slot.block.thinking;
				slot.block.thinkingSignature = JSON.stringify(item);
				reasoningBlocksById.set(item.id, slot.block);
				stream.push({
					type: "thinking_end",
					contentIndex: slot.contentIndex,
					content: slot.block.thinking,
					partial: output,
				});
				outputSlots.delete(event.output_index);
			} else if (item.type === "message" && slot?.type === "text") {
				slot.block.text = item.content?.map((c) => (c.type === "output_text" ? c.text : c.refusal)).join("") || "";
				slot.block.textSignature = encodeTextSignatureV1(item.id, item.phase ?? undefined);
				stream.push({
					type: "text_end",
					contentIndex: slot.contentIndex,
					content: slot.block.text,
					partial: output,
				});
				outputSlots.delete(event.output_index);
			} else if (item.type === "function_call" && slot?.type === "toolCall" && slot.input.kind === "json") {
				if (item.arguments) slot.input.arguments.replace(item.arguments);
				Object.assign(slot.block, slot.input.arguments.finish());
				if (item.namespace !== undefined) slot.block.namespace = item.namespace;
				unfinishedToolCalls.delete(slot.block);
				stream.push({
					type: "toolcall_end",
					contentIndex: slot.contentIndex,
					toolCall: slot.block,
					partial: output,
				});
				outputSlots.delete(event.output_index);
			} else if (item.type === "custom_tool_call" && slot?.type === "toolCall" && slot.input.kind === "custom") {
				pushToolCallDelta(slot, closeCustomInput(slot.block, slot.input, item.input));
				if (item.namespace !== undefined) slot.block.namespace = item.namespace;
				unfinishedToolCalls.delete(slot.block);
				stream.push({
					type: "toolcall_end",
					contentIndex: slot.contentIndex,
					toolCall: slot.block,
					partial: output,
				});
				outputSlots.delete(event.output_index);
			}
		} else if (event.type === "response.completed" || event.type === "response.incomplete") {
			finalizeResponse(event.response);
		} else if (event.type === "error") {
			throw new Error(`Error Code ${event.code}: ${event.message}` || "Unknown error");
		} else if (event.type === "response.failed") {
			sawTerminalResponseEvent = true;
			output.rawStopReason = event.response?.status;
			const error = event.response?.error;
			const details = event.response?.incomplete_details;
			const msg = error
				? `${error.code || "unknown"}: ${error.message || "no message"}`
				: details?.reason
					? `incomplete: ${details.reason}`
					: "Unknown error (no error details in response)";
			throw new Error(msg);
		}
	}
	if (!sawTerminalResponseEvent) {
		throw new Error("OpenAI Responses stream ended before a terminal response event");
	}
	// 智能体会执行最终消息中的每个工具调用，因此拒绝提交未收到 output_item.done 的调用。其参数可能被截断或错配，
	// 例如服务端未按规范提供 output_index。
	if (output.stopReason === "toolUse") {
		for (const toolCall of unfinishedToolCalls) {
			throw new Error(
				`OpenAI Responses stream completed with an unfinished tool call: ${toolCall.name} (${toolCall.id})`,
			);
		}
	}
}

/**
 * 记录回放时 API 未交给模型的推理项及各自原因。GPT-6.2 起，
 * OpenAI 会移除历史输入被修改后产生的推理（`prefix_mismatch`），以及其他组织、终端用户或模型生成的推理。
 * 每次回放都会重复报告。
 * 不记录 `turn_boundary`。仅使用当前轮次推理的模型（GPT-5.6 之前的全部模型）每次请求都会报告此前所有轮次的推理项，
 * 这是正常行为，保存这些记录会使会话大小按轮次数的平方增长。
 */
function appendReasoningRemovals(output: AssistantMessage, transformations: Response["input_transformations"]): void {
	// 处理网络输入时兼容旧服务端和代理省略此字段的情况，Codex 也容许格式异常的条目。
	if (!Array.isArray(transformations)) return;
	const removals = transformations.filter(
		(transformation) =>
			transformation?.type === "reasoning" &&
			transformation.action === "removed" &&
			transformation.reason !== "turn_boundary",
	);
	if (removals.length === 0) return;
	appendAssistantMessageDiagnostic(output, {
		type: "openai_input_transformations",
		timestamp: Date.now(),
		details: {
			transformations: removals.map(({ type, id, action, reason }) => ({ type, id, action, reason })),
		},
	});
}

type CustomInput = Extract<ToolCallInput, { kind: "custom" }>;

/** 以 `initialInput` 开始的自定义工具调用的流状态。 */
function customInput(property: string, initialInput: string): CustomInput {
	const buffer = { input: "", started: false, closed: false };
	return {
		kind: "custom",
		property,
		buffer,
		unsent: appendGrammarToolInputJsonDelta(buffer, property, initialInput) ?? "",
	};
}

/** 追加自定义工具的输入增量，返回对应的 JSON 参数文本片段。 */
function appendCustomInput(block: ToolCall, input: CustomInput, delta: string): string | undefined {
	return sendCustomInput(block, input, appendGrammarToolInputJsonDelta(input.buffer, input.property, delta));
}

/** 结束自定义工具输入流，若提供商发来完整输入则用它收尾。 */
function closeCustomInput(block: ToolCall, input: CustomInput, finalInput: string | undefined): string | undefined {
	return sendCustomInput(block, input, closeGrammarToolInputJson(input.buffer, input.property, finalInput));
}

function sendCustomInput(block: ToolCall, input: CustomInput, jsonDelta: string | undefined): string | undefined {
	block.arguments = { [input.property]: input.buffer.input };
	if (input.unsent === "") return jsonDelta;
	const sent = input.unsent + (jsonDelta ?? "");
	input.unsent = "";
	return sent;
}

function mapStopReason(
	status: OpenAI.Responses.ResponseStatus | undefined,
	incompleteReason?: string,
): { stopReason: StopReason; errorMessage?: string } {
	if (!status) return { stopReason: "stop" };
	switch (status) {
		case "completed":
			return { stopReason: "stop" };
		case "incomplete":
			if (incompleteReason === "max_output_tokens") {
				return { stopReason: "length" };
			}
			return {
				stopReason: "error",
				errorMessage: incompleteReason
					? `Response incomplete: ${incompleteReason}`
					: "Response incomplete without a provider reason",
			};
		case "failed":
		case "cancelled":
			return { stopReason: "error" };
		// 这两种情况需要特殊处理。
		case "in_progress":
		case "queued":
			return { stopReason: "stop" };
		default: {
			const _exhaustive: never = status;
			throw new Error(`Unhandled stop reason: ${_exhaustive}`);
		}
	}
}
