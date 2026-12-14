// openai-completions 的推理回放数据包括推理字段、OpenRouter 的 reasoning_details 和 GitHub Copilot 的 reasoning_opaque，
// 统一保存在思考块的 thinkingSignature 中。
import type { JsonValue } from "../types.ts";

/** 携带纯文本推理内容的助手消息字段，按流式处理的优先级排列。 */
export const OPENAI_COMPLETIONS_REASONING_FIELDS = ["reasoning_content", "reasoning", "reasoning_text"] as const;

export type OpenAICompletionsReasoningField = (typeof OPENAI_COMPLETIONS_REASONING_FIELDS)[number];

type OpenAIReasoningDetailBase = Record<string, JsonValue> & {
	id?: string | null;
	format?: string;
	index?: number;
};

type OpenAIReasoningSummaryDetail = OpenAIReasoningDetailBase & {
	type: "reasoning.summary";
	summary: string;
};

export type OpenAIEncryptedReasoningDetail = OpenAIReasoningDetailBase & {
	type: "reasoning.encrypted";
	data: string;
};

type OpenAIReasoningTextDetail = OpenAIReasoningDetailBase & {
	type: "reasoning.text";
	text: string;
	signature?: string | null;
};

/** OpenRouter 的一条 `reasoning_details` 记录。 */
export type OpenAIReasoningDetail =
	| OpenAIReasoningSummaryDetail
	| OpenAIEncryptedReasoningDetail
	| OpenAIReasoningTextDetail;

/**
 * 会话会持久化 `thinkingSignature`，必须能解码所有历史格式。
 * - `field`：字段名（如 `reasoning_content`），回放时用此字段发送文本。
 * - `details`：OpenRouter 的 `reasoning_details` JSON 数组，原样回放。
 * - `opaque`：包含 GitHub Copilot 不透明推理状态的 JSON 对象 `{ field?, reasoning_opaque }`，随文本回放。没有 `field` 表示收到状态时未附带文本。
 */
export type CompletionsThinkingSignature =
	| { kind: "field"; field: OpenAICompletionsReasoningField }
	| { kind: "details"; details: OpenAIReasoningDetail[] }
	| { kind: "opaque"; field?: OpenAICompletionsReasoningField; opaque: string };

/** 解码已保存的 `thinkingSignature`，值为空或格式未知时返回 undefined。 */
export function decodeThinkingSignature(signature: string | undefined): CompletionsThinkingSignature | undefined {
	if (!signature) return undefined;
	if (isOpenAICompletionsReasoningField(signature)) return { kind: "field", field: signature };
	// 每次请求的每个思考块都会执行此检查。仅 JSON 格式以这些字符开头，先检查前缀比解析失败并抛出异常的开销小得多。
	switch (signature[0]) {
		case "[":
			return decodeDetailsSignature(signature);
		case "{":
			return decodeOpaqueSignature(signature);
		default:
			return undefined;
	}
}

/** 将回放数据编码为 `decodeThinkingSignature` 可以读取的格式。 */
export function encodeThinkingSignature(signature: CompletionsThinkingSignature): string {
	switch (signature.kind) {
		case "field":
			return signature.field;
		case "details":
			return JSON.stringify(signature.details);
		case "opaque":
			return JSON.stringify({ field: signature.field, reasoning_opaque: signature.opaque });
	}
}

function isOpenAICompletionsReasoningField(field: string): field is OpenAICompletionsReasoningField {
	return OPENAI_COMPLETIONS_REASONING_FIELDS.includes(field as OpenAICompletionsReasoningField);
}

function decodeDetailsSignature(signature: string): CompletionsThinkingSignature | undefined {
	const parsed = parseJson(signature);
	return Array.isArray(parsed) && parsed.length > 0 && parsed.every(isOpenAIReasoningDetail)
		? { kind: "details", details: parsed }
		: undefined;
}

function decodeOpaqueSignature(signature: string): CompletionsThinkingSignature | undefined {
	const parsed = parseJson(signature);
	if (!isJsonObject(parsed)) return undefined;
	const { field, reasoning_opaque: opaque } = parsed;
	if (typeof opaque !== "string" || opaque.length === 0) return undefined;
	if (field === undefined) return { kind: "opaque", opaque };
	return typeof field === "string" && isOpenAICompletionsReasoningField(field)
		? { kind: "opaque", field, opaque }
		: undefined;
}

function parseJson(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 检查已保存的值是否符合 `reasoning_details` 条目的格式。 */
function isOpenAIReasoningDetail(detail: unknown): detail is OpenAIReasoningDetail {
	if (!isJsonObject(detail) || !hasValidCommonReasoningDetailFields(detail)) {
		return false;
	}
	switch (detail.type) {
		case "reasoning.summary":
			return typeof detail.summary === "string";
		case "reasoning.encrypted":
			return typeof detail.data === "string";
		case "reasoning.text":
			return (
				typeof detail.text === "string" &&
				(detail.signature === undefined || detail.signature === null || typeof detail.signature === "string")
			);
		default:
			return false;
	}
}

/** 校验 `reasoning_details` 增量。只有签名的 `reasoning.text` 增量统一补上 `text: ""`。 */
export function parseOpenAIReasoningDetail(detail: unknown): OpenAIReasoningDetail | undefined {
	if (isOpenAIReasoningDetail(detail)) return detail;
	if (
		isJsonObject(detail) &&
		hasValidCommonReasoningDetailFields(detail) &&
		detail.type === "reasoning.text" &&
		(detail.text === undefined || detail.text === null) &&
		typeof detail.signature === "string" &&
		detail.signature.length > 0
	) {
		return { ...detail, text: "" } as OpenAIReasoningTextDetail;
	}
	return undefined;
}

function hasValidCommonReasoningDetailFields(candidate: Record<string, unknown>): boolean {
	return (
		(candidate.id === undefined || candidate.id === null || typeof candidate.id === "string") &&
		(candidate.format === undefined || typeof candidate.format === "string") &&
		(candidate.index === undefined || typeof candidate.index === "number")
	);
}

/**
 * 追加 OpenRouter 流式返回的 `reasoning_details` 增量。同一条目的连续文本或摘要增量合并为一项，
 * 不同 `index` 的条目及加密条目分别保留。
 */
export function appendOpenAIReasoningDetail(details: OpenAIReasoningDetail[], detail: OpenAIReasoningDetail): void {
	const lastDetail = details[details.length - 1];
	const sameIndex =
		lastDetail !== undefined &&
		(detail.index === undefined || lastDetail.index === undefined || detail.index === lastDetail.index);
	if (sameIndex && detail.type === "reasoning.text" && lastDetail.type === "reasoning.text") {
		lastDetail.text += detail.text;
		if (detail.signature) lastDetail.signature ||= detail.signature;
		fillMissingCommonReasoningDetailFields(lastDetail, detail);
		return;
	}
	if (sameIndex && detail.type === "reasoning.summary" && lastDetail.type === "reasoning.summary") {
		lastDetail.summary += detail.summary;
		fillMissingCommonReasoningDetailFields(lastDetail, detail);
		return;
	}
	details.push({ ...detail });
}

function fillMissingCommonReasoningDetailFields(
	target: OpenAIReasoningDetailBase,
	source: OpenAIReasoningDetail,
): void {
	target.id ??= source.id;
	target.format ||= source.format;
	target.index ??= source.index;
}

/**
 * 旧会话曾将加密的 `reasoning_details` 条目存入工具调用的 `thoughtSignature`。
 * 这里读取该旧格式，兼容后来移至思考块的存储方式。
 */
export function decodeLegacyToolCallReasoningDetail(
	thoughtSignature: string | undefined,
): OpenAIEncryptedReasoningDetail | undefined {
	if (!thoughtSignature?.startsWith("{")) return undefined;
	const parsed = parseJson(thoughtSignature);
	return isOpenAIReasoningDetail(parsed) &&
		parsed.type === "reasoning.encrypted" &&
		typeof parsed.id === "string" &&
		parsed.id.length > 0 &&
		parsed.data.length > 0
		? parsed
		: undefined;
}
