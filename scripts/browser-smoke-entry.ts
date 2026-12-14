import { createAssistantMessageEventStream, validateToolArguments } from "@earendil-works/pi-ai";
import { complete, getModel, getProviders, streamSimple } from "@earendil-works/pi-ai/compat";
import { Agent, streamProxy } from "@earendil-works/pi-agent-core";
import { obj, str } from "@earendil-works/pi-schema";

// 此入口必须能在浏览器中使用。scripts/check-browser-smoke.mjs 会打包它，
// 防止面向浏览器的包入口意外引入仅适用于 Node 的运行时依赖。
const model = getModel("google", "gemini-2.5-flash");
const schema = obj({ prompt: str() });
const args = validateToolArguments(
	{ name: "prompt", description: "", parameters: schema },
	{ type: "toolCall", id: "1", name: "prompt", arguments: { prompt: 1 } },
);
const stream = createAssistantMessageEventStream();

const agent = new Agent({ initialState: { model }, streamFn: streamSimple });
agent.steer({ role: "user", content: [{ type: "text", text: "queued" }], timestamp: 0 });

console.log(
	model.id,
	getProviders().length,
	typeof complete,
	schema.type,
	args.prompt,
	typeof stream.push,
	agent.hasQueuedMessages(),
	typeof streamProxy,
);
