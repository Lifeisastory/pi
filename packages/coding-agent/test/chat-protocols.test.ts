import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Context, InMemoryModelsStore, type KnownApi } from "@earendil-works/pi-ai";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AuthStorage } from "../src/core/auth-storage.ts";
import { ModelRuntime } from "../src/core/model-runtime.ts";

const context: Context = {
	messages: [{ role: "user", content: "Read index.ts", timestamp: 1 }],
	tools: [
		{
			name: "read",
			description: "Read file",
			parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
		},
	],
};
const fragments = ['{"path":', '"index.ts"}'];
const usage = { input_tokens: 6, output_tokens: 4, total_tokens: 10 };

function reply(api: KnownApi): Response {
	const message = { type: "message", id: "msg_1", role: "assistant", content: [] };
	const call = { type: "function_call", name: "read", id: "fc_1", call_id: "call_1", arguments: "" };
	const events: Record<KnownApi, { type?: string; [key: string]: unknown }[]> = {
		"openai-completions": [
			{ choices: [{ index: 0, delta: { content: "OK" } }] },
			...fragments.map((args, i) => ({
				choices: [
					{
						index: 0,
						delta: {
							tool_calls: [
								{
									index: 0,
									...(i === 0 ? { id: "call_1", type: "function" } : {}),
									function: { ...(i === 0 ? { name: "read" } : {}), arguments: args },
								},
							],
						},
					},
				],
			})),
			{
				choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
				usage: { prompt_tokens: 6, completion_tokens: 4, total_tokens: 10 },
			},
		],
		"openai-responses": [
			{ type: "response.output_item.added", item: message },
			{ type: "response.content_part.added", part: { type: "output_text", text: "", annotations: [] } },
			{ type: "response.output_text.delta", delta: "OK" },
			{
				type: "response.output_item.done",
				item: { ...message, content: [{ type: "output_text", text: "OK", annotations: [] }] },
			},
			{ type: "response.output_item.added", item: call },
			...fragments.map((delta) => ({ type: "response.function_call_arguments.delta", item_id: call.id, delta })),
			{ type: "response.function_call_arguments.done", item_id: call.id, arguments: fragments.join("") },
			{ type: "response.output_item.done", item: { ...call, arguments: fragments.join(""), status: "completed" } },
			{ type: "response.completed", response: { status: "completed", id: "resp_1", output: [], usage } },
		],
		"anthropic-messages": [
			{ type: "message_start", message: { id: "msg_1", usage: { input_tokens: 6, output_tokens: 0 } } },
			{ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
			{ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "OK" } },
			{ type: "content_block_stop", index: 0 },
			{
				type: "content_block_start",
				index: 1,
				content_block: { type: "tool_use", name: "read", id: "toolu_1", input: {} },
			},
			...fragments.map((partial_json) => ({
				type: "content_block_delta",
				index: 1,
				delta: { type: "input_json_delta", partial_json },
			})),
			{ type: "content_block_stop", index: 1 },
			{ type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 4 } },
			{ type: "message_stop" },
		],
	};
	const body = events[api]
		.map((event) => `${event.type ? `event: ${event.type}\n` : ""}data: ${JSON.stringify(event)}\n\n`)
		.join("");
	return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

let dir: string;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "pi-chat-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

async function setup(provider: string, api: string) {
	const modelsPath = join(dir, "models.json");
	writeFileSync(
		modelsPath,
		JSON.stringify({
			providers: {
				[provider]: {
					api,
					apiKey: "test-key",
					baseUrl: api === "anthropic-messages" ? "https://example.test" : "https://example.test/v1",
					...(provider === "deepseek" ? { models: [{ id: "deepseek-v4-flash" }] } : {}),
				},
			},
		}),
	);
	return ModelRuntime.create({
		modelsPath,
		credentials: AuthStorage.inMemory(),
		modelsStore: new InMemoryModelsStore(),
		allowModelNetwork: false,
	});
}

describe.each([
	["deepseek", "deepseek-v4-flash", "openai-completions", "/chat/completions"],
	["openai", "gpt-4o", "openai-completions", "/chat/completions"],
	["openai", "gpt-4o", "openai-responses", "/responses"],
	["anthropic", "claude-haiku-4-5", "anthropic-messages", "/messages"],
] as const)("%s/%s on %s", (provider, id, api, path) => {
	it("sends the key to the configured route and streams text, tool arguments and usage", async () => {
		const runtime = await setup(provider, api);
		expect(runtime.getError()).toBeUndefined();
		const model = runtime.getModel(provider, id)!;
		expect(model.api).toBe(api);
		expect((await runtime.getAvailable(provider)).some((m) => m.id === id)).toBe(true);
		let url = "",
			key: string | null = null;
		const stream = runtime.streamSimple(model, context, {
			fetch: async (input, init) => {
				const request = new Request(input, init);
				url = request.url;
				key = request.headers.get(api === "anthropic-messages" ? "x-api-key" : "authorization");
				return reply(api);
			},
		});
		let text = "",
			args = "";
		for await (const event of stream) {
			if (event.type === "text_delta") text += event.delta;
			if (event.type === "toolcall_delta") args += event.delta;
		}
		const result = await stream.result();
		expect(new URL(url).pathname).toBe(`/v1${path}`);
		expect(new URL(url).origin).toBe("https://example.test");
		expect(key).toBe(api === "anthropic-messages" ? "test-key" : "Bearer test-key");
		expect(text).toBe("OK");
		expect(JSON.parse(args)).toEqual({ path: "index.ts" });
		expect(result).toMatchObject({
			stopReason: "toolUse",
			usage: { input: 6, output: 4, totalTokens: 10 },
			content: [
				{ type: "text", text: "OK" },
				{ type: "toolCall", name: "read", arguments: { path: "index.ts" } },
			],
		});
	});
	it("reports an HTTP error without exposing the API key", async () => {
		const runtime = await setup(provider, api);
		const result = await runtime.completeSimple(runtime.getModel(provider, id)!, context, {
			maxRetries: 0,
			fetch: async () => Response.json({ error: { message: "Access denied" } }, { status: 401 }),
		});
		expect(result.stopReason).toBe("error");
		expect(result.errorMessage).toContain("Access denied");
		expect(result.errorMessage).not.toContain("test-key");
	});
	it("cancels an in-flight request", async () => {
		const runtime = await setup(provider, api);
		const controller = new AbortController();
		let sent = false;
		const result = await runtime.completeSimple(runtime.getModel(provider, id)!, context, {
			signal: controller.signal,
			maxRetries: 0,
			fetch: async (_input, init) => {
				sent = true;
				controller.abort();
				init?.signal?.throwIfAborted();
				return reply(api);
			},
		});
		expect(sent).toBe(true);
		expect(result.stopReason).toBe("aborted");
	});
});
it("rejects unsupported protocols in models.json", async () => {
	const runtime = await setup("custom", "unsupported");
	expect(runtime.getError()).toContain("api");
	expect(runtime.getProvider("custom")).toBeUndefined();
});
