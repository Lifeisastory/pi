// 统一处理各提供商的 HTTP 错误对象。
// 代理或网关返回非 2xx 响应时，SDK 可能无法将响应正文合并到 error.message。状态码和正文仍在错误对象中，
// 但各 SDK 的字段名不同。仅读取 error.message 会丢失正文，
// 只剩 “403 status code (no body)” 或 “Unknown: UnknownError”。
// normalizeProviderError 检查 Mistral、openai、@google/genai 和 AWS Bedrock 的已知字段并返回统一结构，
// 供提供商拼接展示文本。Anthropic 和 @google/genai 常将正文并入消息，
// messageCarriesBody 可避免重复展示。

import { ownedSlice } from "./text.ts";

export const MAX_PROVIDER_ERROR_BODY_CHARS = 4000;

export interface NormalizedProviderError {
	/** 从 SDK 错误对象中提取的 HTTP 状态码，可能缺失。 */
	status?: number;
	/** HTTP 正文中的原始错误原因，已去除首尾空白并按上限截断。 */
	body?: string;
	/** 取 `error.message`。抛出非 `Error` 值时取 `safeJsonStringify(error)`。 */
	message: string;
	/** `message` 已含正文、无需再追加时为 true。 */
	messageCarriesBody: boolean;
}

type SdkErrorShape = Error & {
	statusCode?: unknown;
	status?: unknown;
	body?: unknown;
	error?: unknown;
	$metadata?: { httpStatusCode?: unknown };
	$response?: { statusCode?: unknown; body?: unknown };
};

export function normalizeProviderError(error: unknown): NormalizedProviderError {
	if (!(error instanceof Error)) {
		return { message: safeJsonStringify(error), messageCarriesBody: false };
	}

	const sdkError = error as SdkErrorShape;
	const status = extractStatus(sdkError);
	const body = extractBody(sdkError);
	const messageCarriesBody = body === undefined || error.message.includes(body);
	const message = status === undefined && body === undefined ? withCauseDetail(error) : error.message;

	return {
		status,
		body,
		message,
		messageCarriesBody,
	} satisfies NormalizedProviderError;
}

const MAX_CAUSE_DEPTH = 5;

/**
 * 连接层故障不含状态码或正文，SDK 常用通用消息代替真实原因（如 `openai` 的 “Connection error.”）。
 * 真实原因往往在两层 `cause` 之后，如 undici 的 “fetch failed” 包装了 connect ECONNREFUSED。
 * 附上最深层原因，使只展示消息的调用方也能看到它。
 */
export function withCauseDetail(error: Error): string {
	let deepest: Error | undefined;
	let current: unknown = error.cause;
	for (let depth = 0; depth < MAX_CAUSE_DEPTH && current instanceof Error; depth++) {
		deepest = current;
		current = current.cause;
	}
	if (!deepest) return error.message;
	let detail = (deepest.message || deepest.name).trim();
	const code = (deepest as Error & { code?: unknown }).code;
	if ((typeof code === "string" || typeof code === "number") && !detail.includes(String(code))) {
		detail = detail ? `${detail} (${code})` : String(code);
	}
	if (!detail || error.message.includes(detail)) return error.message;
	return error.message ? `${error.message}: ${detail}` : detail;
}

/**
 * 依次从 Mistral 的 `statusCode`、`openai` 和 `@google/genai` 的 `status`、Bedrock 的 `$metadata.httpStatusCode` 和 `$response.statusCode` 提取首个数值状态码。
 */
function extractStatus(error: SdkErrorShape): number | undefined {
	if (typeof error.statusCode === "number") return error.statusCode;
	if (typeof error.status === "number") return error.status;
	if (typeof error.$metadata?.httpStatusCode === "number") return error.$metadata.httpStatusCode;
	if (typeof error.$response?.statusCode === "number") return error.$response.statusCode;
	return undefined;
}

/**
 * 依次尝试 Mistral 的 `body` 字符串、`openai` 的 `error` JSON 对象、Bedrock 的 `$response.body`，
 * 取首个可用正文并限长。
 * 跳过空对象和尚未读取的响应流，避免显示 {} 或序列化后的流内部状态。
 */
function extractBody(error: SdkErrorShape): string | undefined {
	const bodyText = pickBodyText(error);
	if (bodyText === undefined) return undefined;
	const trimmed = bodyText.trim();
	if (trimmed.length === 0) return undefined;
	return truncateErrorText(trimmed, MAX_PROVIDER_ERROR_BODY_CHARS);
}

function pickBodyText(error: SdkErrorShape): string | undefined {
	if (typeof error.body === "string") return error.body;
	if (isPlainNonEmptyObject(error.error)) return safeJsonStringify(error.error);
	const responseBody = error.$response?.body;
	if (typeof responseBody === "string") return responseBody;
	if (isReadableStreamLike(responseBody)) return undefined;
	if (isPlainNonEmptyObject(responseBody)) return safeJsonStringify(responseBody);
	return undefined;
}

function isReadableStreamLike(value: unknown): boolean {
	return typeof value === "object" && value !== null && "pipe" in value && typeof value.pipe === "function";
}

/**
 * 只把普通对象作为 HTTP 正文。AWS SDK v3 的 `$response.body` 可能是流或响应包装类实例。
 * 将它序列化会产生 _events 等内部数据，拼接展示文本时反而覆盖包含真实异常（输入过长、模式验证详情等）的 `error.message`。
 * 类实例按无正文处理，令 `messageCarriesBody` 保持为 true。原型检查还能补足上方的 `pipe` 检查，
 * 排除只有 pipeTo、pipeThrough 的 Web ReadableStream 和其他 SDK 包装类，
 * 同时保留解析自 JSON 的普通对象。
 */
function isPlainNonEmptyObject(value: unknown): boolean {
	if (typeof value !== "object" || value === null) return false;
	const proto = Object.getPrototypeOf(value);
	if (proto !== Object.prototype && proto !== null) return false;
	return Object.keys(value).length > 0;
}

/**
 * 生成可展示的错误文本。消息已含正文（常见于 Anthropic 和 `@google/genai`）或未提取到正文和状态码时原样返回消息。
 * 否则返回“<状态码>: <正文>”，有提供商前缀时为“<前缀> (<状态码>): <正文>”。
 */
export function formatProviderError(norm: NormalizedProviderError, prefix?: string): string {
	if (norm.messageCarriesBody || norm.status === undefined || norm.body === undefined) {
		return prefix !== undefined && norm.status !== undefined
			? `${prefix} (${norm.status}): ${norm.message}`
			: norm.message;
	}
	return prefix !== undefined ? `${prefix} (${norm.status}): ${norm.body}` : `${norm.status}: ${norm.body}`;
}

export function truncateErrorText(text: string, maxChars: number): string {
	if (text.length <= maxChars) return text;
	return `${ownedSlice(text, 0, maxChars)}... [truncated ${text.length - maxChars} chars]`;
}

export function safeJsonStringify(value: unknown): string {
	try {
		const serialized = JSON.stringify(value);
		return serialized === undefined ? String(value) : serialized;
	} catch {
		return String(value);
	}
}
