import type { AssistantMessage } from "../types.ts";

/**
 * 匹配各提供商因输入超过模型上下文窗口或请求字节数超过上限而返回的错误。下方保留上游原始错误样例，便于核对正则表达式。
 *
 * - Anthropic: "prompt is too long: 213462 tokens > 200000 maximum"
 * - Anthropic: "413 {\"error\":{\"type\":\"request_too_large\",\"message\":\"Request exceeds the maximum size\"}}"
 * - OpenAI: "Your input exceeds the context window of this model"
 * - OpenAI/LiteLLM: "Requested token count exceeds the model's maximum context length of 131072 tokens"
 * - LiteLLM 调用前检查: "litellm.ContextWindowExceededError: ... Context Window exceeded for given call."
 * - 兼容 OpenAI 的端点: "Input length (265330) exceeds model's maximum context length (262144)."
 * - Google: "The input token count (1196265) exceeds the maximum number of tokens allowed (1048575)"
 * - xAI: "This model's maximum prompt length is 131072 but the request contains 537812 tokens"
 * - Groq: "Please reduce the length of the messages or completion"
 * - OpenRouter: "This endpoint's maximum context length is X tokens. However, you requested about Y tokens"
 * - OpenRouter/Poolside: "Input length X exceeds the maximum allowed input length of Y tokens."
 * - Together AI: "The input (X tokens) is longer than the model's context length (Y tokens)."
 * - llama.cpp: "the request exceeds the available context size, try increasing it"
 * - LM Studio: "tokens to keep from the initial prompt is greater than the context length"
 * - GitHub Copilot: "prompt token count of X exceeds the limit of Y"
 * - GitHub Copilot: 'github-copilot API error (413): {"message":"failed to parse request","code":""}'
 * - MiniMax: "invalid params, context window exceeds limit"
 * - Kimi For Coding: "Your request exceeded model token limit: X (requested: Y)"
 * - DS4: "Prompt has X tokens, but the configured context size is Y tokens"
 * - Cerebras: "400/413 status code (no body)"
 * - OpenCode Go: '400: {..."message":"Upstream request failed: [invalid_request_error] decoded body exceeds 50331648 bytes ..."}'
 * - Mistral: "Prompt contains X tokens ... too large for model with Y maximum context length"
 * - z.ai: `{"code":"1261","message":"Prompt too long"}`, `{"code":"1261","message":"Prompt exceeds max length"}` （中国区端点），或通过 usage.input > contextWindow 识别静默溢出。
 * - 小米 MiMo：输入被截断至窗口大小，finish_reason 为 length 且无输出。
 * - DashScope/Qwen: "Range of input length should be [1, X]" (HTTP 400 invalid_parameter_error)
 * - Ollama: 有些部署静默截断，其他部署会明确报错，如 "prompt too long; exceeded max context length by X tokens"
 */
const OVERFLOW_PATTERNS = [
	/prompt (?:is )?too long/i, // Anthropic 和 z.ai 的 token 数超限。
	/prompt exceeds max length/i, // z.ai 中国区端点的 token 数超限。
	/(?<![a-z0-9_])request_too_large(?![a-z0-9_])/i, // 精确匹配 Anthropic 请求字节数超限的错误码，避免误匹配较长标识符。
	/decoded body exceeds \d+ bytes/i, // OpenCode Go 的请求字节数超限，返回 HTTP 400。
	/input is too long for requested model/i, // Amazon Bedrock
	/exceeds the context window/i, // OpenAI 的 Completions 和 Responses API。
	/exceeds (?:the )?(?:model'?s )?maximum context length(?: of [\d,]+ tokens?|\s*\([\d,]+\))/i, // 兼容 OpenAI 的代理（LiteLLM）。
	/context window exceeded/i, // LiteLLM 调用前检查（ContextWindowExceededError）。
	/input token count.*exceeds the maximum/i, // Google（Gemini）
	/maximum prompt length is \d+/i, // xAI（Grok）
	/reduce the length of the messages/i, // Groq
	/maximum context length is \d+ tokens/i, // OpenRouter（大多数后端）
	/exceeds (?:the )?maximum allowed input length of [\d,]+ tokens?/i, // OpenRouter/Poolside
	/input \(\d+ tokens\) is longer than the model'?s context length \(\d+ tokens\)/i, // Together AI
	/exceeds the limit of \d+/i, // GitHub Copilot
	/exceeds the available context size/i, // llama.cpp 服务端。
	/greater than the context length/i, // LM Studio
	/context window exceeds limit/i, // MiniMax
	/exceeded model token limit/i, // Kimi For Coding
	/too large for model with \d+ maximum context length/i, // Mistral
	/prompt has [\d,]+ tokens?, but the configured context size is [\d,]+ tokens?/i, // DS4 服务端。
	/model_context_window_exceeded/i, // z.ai 将非标准 finish_reason 作为错误文本返回。
	/prompt too long; exceeded (?:max )?context length/i, // Ollama 明确报告的溢出错误。
	/range of input length should be/i, // DashScope / Qwen Token Plan
	/context[_ ]length[_ ]exceeded/i, // 通用兜底规则。
	/too many tokens/i, // 通用兜底规则。
	/token limit exceeded/i, // 通用兜底规则。
	// 所有提供商的 HTTP 413 均表示请求过大，与正文无关。
	// 仅匹配 SDK 原始错误和 formatProviderError 生成的前缀，避免误匹配正文提及的状态码。
	/^(?:[\w -]+ API error \(413\):|413(?:\s|:|$))/i,
];

const CEREBRAS_BODYLESS_OVERFLOW_PATTERN = /^4(?:00|13)\s*(?:status code)?\s*\(no body\)/i;

/**
 * 排除限流、服务端错误等已知的非溢出错误。即使同时匹配 OVERFLOW_PATTERNS，也以这些排除规则为准。
 * 例如 Bedrock 限流消息 “ThrottlingException: Too many tokens, please wait before trying again.” 也会匹配 /too many tokens/i。
 */
const NON_OVERFLOW_PATTERNS = [
	/^(Throttling error|Service unavailable):/i, // AWS Bedrock 的非溢出错误，匹配 formatBedrockError 生成的可读前缀。
	/rate limit/i, // 通用限流错误。
	/too many requests/i, // 常见 HTTP 429 格式。
];

/**
 * 判断助手消息是否表明上下文溢出。
 * 1. 显式报错：多数提供商返回 stopReason 为 error 和可识别的错误消息。
 * 2. 静默溢出：提供商成功返回，但 usage.input 与 cacheRead 之和超过上下文窗口。
 * 3. 长度停止：小米 MiMo 在输入填满窗口且无输出时返回 length。
 *
 * ## 检测可靠性
 * 提供商明确报告超限时可直接识别，下列示例保留上游错误原文。
 *
 * - Anthropic: "prompt is too long: X tokens > Y maximum" 或 "request_too_large"
 * - OpenAI（Completions 和 Responses）："exceeds the context window"、"exceeds the model's maximum context length of X tokens" 或 "exceeds model's maximum context length (X)"
 * - Google Gemini: "input token count exceeds the maximum"
 * - xAI (Grok): "maximum prompt length is X but request contains Y"
 * - Groq: "reduce the length of the messages"
 * - GitHub Copilot: HTTP 413 "failed to parse request" (请求字节数超限)
 * - Cerebras: 400/413 status code (no body)
 * - OpenCode Go: HTTP 400 "decoded body exceeds X bytes" (请求字节数超限)
 * - Mistral: "Prompt contains X tokens ... too large for model with Y maximum context length"
 * - OpenRouter (大多数后端): "maximum context length is X tokens"
 * - OpenRouter/Poolside: "Input length X exceeds the maximum allowed input length of Y tokens."
 * - Together AI: "The input (X tokens) is longer than the model's context length (Y tokens)."
 * - llama.cpp: "exceeds the available context size"
 * - LM Studio: "greater than the context length"
 * - Kimi For Coding: "exceeded model token limit: X (requested: Y)"
 * - DS4: "Prompt has X tokens, but the configured context size is Y tokens"
 * - DashScope/Qwen: "Range of input length should be [1, X]"
 * - z.ai: "Prompt too long"
 *
 * 以下情况只能尽力判断。
 * - z.ai 有时静默接受超长输入，有时返回限流错误。传入 contextWindow 可识别输入总量超限。
 * - 小米 MiMo 可能将输入截断至窗口大小，再以 length 结束且输出量为零。传入 contextWindow 可检测该组合。
 * - 部分 Ollama 部署明确报错，部分会静默截断。缺少预期 token 数，无法在此检测后者。
 *
 * ## 自定义提供商
 * 自定义模型的溢出消息可能未被收录。发送一个超过窗口的请求，检查响应的 errorMessage，
 * 编写匹配规则并加入本文件的 OVERFLOW_PATTERNS，也可在调用本函数前自行检查错误消息。
 *
 * @param message 待检查的助手消息
 * @param contextWindow 可选的窗口大小，用于检测静默溢出和填满窗口后的零输出。
 * @returns 消息表明上下文溢出时返回 true。
 */
export function isContextOverflow(message: AssistantMessage, contextWindow?: number): boolean {
	// 情况一：匹配显式错误消息。
	if (message.stopReason === "error" && message.errorMessage) {
		// 跳过已知非溢出错误，如流量控制或请求频率限制。
		const isNonOverflow = NON_OVERFLOW_PATTERNS.some((p) => p.test(message.errorMessage!));
		if (!isNonOverflow) {
			if (OVERFLOW_PATTERNS.some((p) => p.test(message.errorMessage!))) {
				return true;
			}
			if (message.provider === "cerebras" && CEREBRAS_BODYLESS_OVERFLOW_PATTERN.test(message.errorMessage)) {
				return true;
			}
		}
	}

	// 情况二：静默溢出，z.ai 等提供商成功返回但用量已超出窗口。
	if (contextWindow && message.stopReason === "stop") {
		const inputTokens = message.usage.input + message.usage.cacheRead;
		if (inputTokens > contextWindow) {
			return true;
		}
	}

	// 情况三：小米 MiMo 等服务端将超长输入截至窗口上限，未给输出留空间。
	// stopReason 为 length，output 为 0，input 与 cacheRead 之和达到上下文窗口的 99% 或以上。
	if (contextWindow && message.stopReason === "length" && message.usage.output === 0) {
		const inputTokens = message.usage.input + message.usage.cacheRead;
		if (inputTokens >= contextWindow * 0.99) {
			return true;
		}
	}

	return false;
}

/**
 * 检查因长度限制停止时是否尚未达到调用方或模型预期的输出上限。
 * 上下文不足或提供商截断可能导致此情况，调用方可尝试一次压缩后重试。`desiredMaxOutput` 必须是按上下文收紧前的原始限制。
 */
export function isRecoverableLength(message: AssistantMessage, desiredMaxOutput: number): boolean {
	return message.stopReason === "length" && desiredMaxOutput > 0 && message.usage.output < desiredMaxOutput;
}

/** 返回上下文溢出匹配规则，供测试使用。 */
export function getOverflowPatterns(): RegExp[] {
	return [...OVERFLOW_PATTERNS];
}
