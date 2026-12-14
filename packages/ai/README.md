# Pi AI

This package provides streaming chat, tool calls, cancellation, retries and token accounting for the coding agent. It supports image input when the model declares it. The built-in catalog contains chat models only.

| Provider | Default API | Environment variable |
| --- | --- | --- |
| DeepSeek | `openai-completions` | `DEEPSEEK_API_KEY` |
| OpenAI | `openai-responses` | `OPENAI_API_KEY` |
| Anthropic | `anthropic-messages` | `ANTHROPIC_API_KEY` |

## SDK

Use the provider collection for built-in models. Set the corresponding API key before making a request.

```ts
import { builtinModels, getBuiltinModel } from "@earendil-works/pi-ai/providers/all";

const models = builtinModels();
const model = getBuiltinModel("openai", "gpt-4o");
const stream = models.streamSimple(model, {
    messages: [{ role: "user", content: "Explain a TypeScript type guard.", timestamp: Date.now() }],
});
for await (const event of stream) {
    if (event.type === "text_delta") process.stdout.write(event.delta);
}
const result = await stream.result();
if (result.stopReason === "error") throw new Error(result.errorMessage);
```

The root entry exports `createModels`, `createProvider` and `fauxProvider` for custom and offline sessions. The `/models` entry skips the built-in catalogs. The `/compat` entry registers the three chat APIs for global dispatch. The [catalog guide](catalog/README.md) explains how to regenerate model metadata. See the coding agent guide for `models.json` settings and API key login.

OAuth, subscription login, image generation, classifiers and the standalone `pi-ai` executable have been removed.
