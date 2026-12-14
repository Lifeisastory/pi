import { describe, expect, it } from "vitest";
import type { AssistantMessage } from "../src/types.ts";
import { isContextOverflow, isRecoverableLength } from "../src/utils/overflow.ts";

function createErrorMessage(errorMessage: string, provider = "ollama"): AssistantMessage {
	return {
		role: "assistant",
		content: [],
		api: "openai-completions",
		provider,
		model: "qwen3.5:35b",
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: {
				input: 0,
				output: 0,
				cacheRead: 0,
				cacheWrite: 0,
				total: 0,
			},
		},
		stopReason: "error",
		errorMessage,
		timestamp: Date.now(),
	};
}

describe("isContextOverflow", () => {
	// HTTP 413 规则不区分提供商。带 Copilot 前缀和不带此前缀的样例各一个即可覆盖两个正则分支，无前缀格式覆盖 SDK 原始输出。
	it.each([
		'github-copilot API error (413): {"message":"failed to parse request","code":""}', // formatProviderError 的前缀。
		"custom-provider API error (413): Payload Too Large", // 任意提供商均适用，包括 Copilot。
		'413 {"error":{"message":"failed to parse request","code":""}}', // SDK 原始错误。
		'413: {"code":"plugin_request_too_large","message":"request too large"}', // 仅凭状态码即可判断溢出。
		"413", // 字符串末尾只有状态码。
	])("detects provider-independent request-size overflow: %s", (errorMessage) => {
		// 即使用量为零且 token 窗口很大，请求也可能超过字节数上限。
		expect(isContextOverflow(createErrorMessage(errorMessage), 1_000_000)).toBe(true);
		expect(isContextOverflow(createErrorMessage(errorMessage))).toBe(true);
	});

	// OpenCode Go 在请求正文超限时返回 HTTP 400。
	// “Upstream request failed” 前缀也匹配暂时故障重试规则，必须优先判断溢出才能触发压缩，
	// 避免原样重发（#12625）。
	it("detects OpenCode Go request body size overflow sent as HTTP 400", () => {
		const errorMessage =
			'400: {"param":null,"type":"invalid_request_error","code":"invalid_request_error","message":"Upstream request failed: [invalid_request_error] decoded body exceeds 50331648 bytes (request_id: gw-ede9672ddf8c-33635dd)"}';
		expect(isContextOverflow(createErrorMessage(errorMessage, "opencode-go"), 1_000_000)).toBe(true);
	});

	// #12343 回归测试：request_too_large 必须是完整错误码，不能仅为其他标识符的子串。
	it.each([
		"request_too_large",
		'400 {"error":{"type":"request_too_large","message":"Request exceeds the maximum size"}}',
		"Anthropic error: REQUEST_TOO_LARGE",
	])("detects a complete request-size error code: %s", (errorMessage) => {
		expect(isContextOverflow(createErrorMessage(errorMessage))).toBe(true);
	});

	it.each([
		'400 {"code":"plugin_request_too_large","message":"plugin input rejected"}',
		"400 invalid_request_error: my_plugin_request_too_large_flag was set",
		"Unknown error code xrequest_too_large",
		"Unknown error code request_too_large2",
		"Unknown error code request_too_large_flag",
	])("does not match request-size error codes inside longer identifiers: %s", (errorMessage) => {
		// #12343 回归测试。
		expect(isContextOverflow(createErrorMessage(errorMessage), 200000)).toBe(false);
	});

	it.each([
		'github-copilot API error (400): {"message":"failed to parse request","code":""}', // 正文相同，状态码不同。
		"custom-provider API error (429): Too many requests",
		'github-copilot API error (400): {"message":"failed to parse request: invalid value 413"}', // 仅正文中出现 413。
		"custom-provider API error (400): upstream mentioned OpenAI API error (413): invalid input", // 开头没有 413。
		"custom-provider API error (4130): invalid input", // 数字 413 是前缀而非状态码。
		"4130 failed to parse request", // 单独的 4130 不匹配 413。
	])("does not mistake unrelated errors for request-size overflow: %s", (errorMessage) => {
		expect(isContextOverflow(createErrorMessage(errorMessage))).toBe(false);
	});

	it("limits HTTP-status matching to failed responses", () => {
		const message = createErrorMessage('OpenAI API error (413): {"message":"failed to parse request"}');
		expect(isContextOverflow({ ...message, stopReason: "aborted" })).toBe(false);
		expect(isContextOverflow({ ...message, stopReason: "stop" })).toBe(false);
	});

	it("detects explicit Ollama prompt-too-long errors", () => {
		const message = createErrorMessage("400 `prompt too long; exceeded max context length by 100918 tokens`");
		expect(isContextOverflow(message, 32768)).toBe(true);
	});

	it("detects z.ai prompt-too-long errors", () => {
		// #9805 回归测试。
		const message = createErrorMessage('400 {"code":"1261","message":"Prompt too long"}', "zai");
		expect(isContextOverflow(message, 1048576)).toBe(true);
	});

	it("detects z.ai CN endpoint prompt-exceeds-max-length errors", () => {
		// #10208 回归测试。
		const message = createErrorMessage('400 {"code":"1261","message":"Prompt exceeds max length"}', "zai");
		expect(isContextOverflow(message, 1048576)).toBe(true);
	});

	it("detects Together AI context length errors", () => {
		const message = createErrorMessage(
			"400 The input (516368 tokens) is longer than the model's context length (262144 tokens).",
		);
		expect(isContextOverflow(message, 262144)).toBe(true);
	});

	it("detects LiteLLM-wrapped OpenAI maximum context length errors", () => {
		const message = createErrorMessage(
			"Error: 503 litellm.ServiceUnavailableError: litellm.MidStreamFallbackError: litellm.APIConnectionError: APIConnectionError: OpenAIException - Requested token count exceeds the model's maximum context length of 131072 tokens.",
		);
		expect(isContextOverflow(message, 131072)).toBe(true);
	});

	it("detects LiteLLM pre-call ContextWindowExceededError", () => {
		// #11492 回归测试。
		const message = createErrorMessage(
			'400: {"message":"litellm.ContextWindowExceededError: litellm.BadRequestError: litellm._pre_call_checks: Context Window exceeded for given call. No models have context window large enough for this call.\nModel=Qwen3.8-Flash-Next, Max Input Tokens=262144, Got=265262\nmodel=Qwen3.8-Flash-Next. context_window_fallbacks=None. fallbacks=[]."}',
		);
		expect(isContextOverflow(message, 262144)).toBe(true);
	});

	it("detects OpenAI-compatible parenthesized maximum context length errors", () => {
		const message = createErrorMessage(
			"Error: 400 Input length (265330) exceeds model's maximum context length (262144).",
		);
		expect(isContextOverflow(message, 262144)).toBe(true);
	});

	it("detects OpenRouter Poolside maximum allowed input length errors", () => {
		const message = createErrorMessage(
			"Provider returned error: Input length 131393 exceeds the maximum allowed input length of 131040 tokens.",
		);
		expect(isContextOverflow(message, 131072)).toBe(true);
	});

	it("detects DS4 configured context size errors", () => {
		const message = createErrorMessage(
			"400 Prompt has 256468 tokens, but the configured context size is 256000 tokens",
		);
		expect(isContextOverflow(message, 256000)).toBe(true);

		const commaMessage = createErrorMessage(
			"Prompt has 5,958,968 tokens, but the configured context size is 256,000 tokens",
		);
		expect(isContextOverflow(commaMessage, 256000)).toBe(true);
	});

	it("does not treat generic non-overflow Ollama errors as overflow", () => {
		const message = createErrorMessage("500 `model runner crashed unexpectedly`");
		expect(isContextOverflow(message, 32768)).toBe(false);
	});

	it("only treats bodyless 400 errors as overflow for Cerebras", () => {
		// #9482 回归测试：所有提供商的 HTTP 413 都表示请求过大，但目前只确认 Cerebras 的无正文 HTTP 400 表示溢出。
		const errorMessage = "400 status code (no body)";
		expect(isContextOverflow(createErrorMessage(errorMessage, "cerebras"), 131072)).toBe(true);
		expect(isContextOverflow(createErrorMessage(errorMessage, "opencode-go"), 1000000)).toBe(false);
	});

	it("does not treat Bedrock throttling 'Too many tokens' as overflow", () => {
		// 此处 Bedrock 返回 HTTP 429 表示限流，与上下文溢出无关。
		// formatBedrockError 为 ThrottlingException 添加可读前缀。
		const message = createErrorMessage("Throttling error: Too many tokens, please wait before trying again.");
		expect(isContextOverflow(message, 200000)).toBe(false);
	});

	it("does not treat Bedrock service unavailable as overflow", () => {
		const message = createErrorMessage("Service unavailable: The service is temporarily unavailable.");
		expect(isContextOverflow(message, 200000)).toBe(false);
	});

	it("does not treat generic rate limit errors as overflow", () => {
		const message = createErrorMessage("Rate limit exceeded, please retry after 30 seconds.");
		expect(isContextOverflow(message, 200000)).toBe(false);
	});

	it("does not treat HTTP 429 style errors as overflow", () => {
		const message = createErrorMessage("Too many requests. Please slow down.");
		expect(isContextOverflow(message, 200000)).toBe(false);
	});

	function createLengthStopMessage(options: {
		input: number;
		cacheRead: number;
		output: number;
		cacheWrite?: number;
		api?: AssistantMessage["api"];
		provider?: string;
		model?: string;
	}): AssistantMessage {
		const cacheWrite = options.cacheWrite ?? 0;
		return {
			role: "assistant",
			content: [],
			api: options.api ?? "openai-completions",
			provider: options.provider ?? "test-provider",
			model: options.model ?? "test-model",
			usage: {
				input: options.input,
				output: options.output,
				cacheRead: options.cacheRead,
				cacheWrite,
				totalTokens: options.input + options.cacheRead + cacheWrite + options.output,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
			stopReason: "length",
			timestamp: Date.now(),
		};
	}

	it("detects Xiaomi-style overflow (length stop with zero output and filled context)", () => {
		const message = createLengthStopMessage({
			input: 58,
			cacheRead: 1048512,
			output: 0,
			provider: "xiaomi",
			model: "mimo-v2.6-pro",
		});
		expect(isContextOverflow(message, 1048576)).toBe(true);
	});

	it("treats a length stop below the desired output limit as recoverable", () => {
		const message = createLengthStopMessage({
			input: 3,
			cacheRead: 253584,
			cacheWrite: 25554,
			output: 16,
			api: "openai-responses",
			provider: "openai",
			model: "gpt-5.6-sol",
		});
		expect(isRecoverableLength(message, 128000)).toBe(true);
	});

	it("does not recover a length stop that reached the desired output limit", () => {
		const message = createLengthStopMessage({ input: 4062, cacheRead: 0, output: 1024 });
		expect(isRecoverableLength(message, 1024)).toBe(false);
	});

	it("treats zero-output length stops as recoverable without context metadata", () => {
		const message = createLengthStopMessage({ input: 100, cacheRead: 0, output: 0 });
		expect(isRecoverableLength(message, 128000)).toBe(true);
	});

	it("does not treat normal length stops with output as context overflow", () => {
		const message = createLengthStopMessage({ input: 1000, cacheRead: 0, output: 4096 });
		expect(isContextOverflow(message, 200000)).toBe(false);
	});

	it("does not treat zero-output length stops far below context as context overflow", () => {
		const message = createLengthStopMessage({ input: 100, cacheRead: 0, output: 0 });
		expect(isContextOverflow(message, 200000)).toBe(false);
	});
});
