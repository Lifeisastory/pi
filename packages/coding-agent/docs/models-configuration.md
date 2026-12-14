# Models and API keys

Pi reads built-in chat models and a local `models.json` from the [agent directory](configuration.md). The CLI uses API keys. See [authentication commands](../README.md#models-and-api-keys) for login, logout and local credential checks.

## Add a compatible endpoint

Choose an endpoint you trust. Put its key in the environment variable named by `apiKey`. Replace the example URL and ID with values supported by your endpoint.

```json
{
  "providers": {
    "office": {
      "baseUrl": "https://example.test/v1",
      "api": "openai-completions",
      "apiKey": "$OFFICE_API_KEY",
      "models": [
        { "id": "code-model", "contextWindow": 32768, "maxTokens": 4096 }
      ]
    }
  }
}
```

Use `pi --list-models --provider office` to check selection and `pi --model office/code-model` to start a session. Listing models checks local availability. It does not verify endpoint access.

| API | Example base URL | Endpoint |
| --- | --- | --- |
| `openai-completions` | `https://example.test/v1` | `/v1/chat/completions` |
| `openai-responses` | `https://example.test/v1` | `/v1/responses` |
| `anthropic-messages` | `https://example.test` | `/v1/messages` |

## Change a built-in model

Use the existing provider ID to override a built-in provider. Provider-level `api` and `baseUrl` affect inherited models. Use `modelOverrides` for fields on existing model IDs, or `models` to declare additional IDs. Setting the correct context window matters for [compaction](compaction.md).

The [JSON Schema](../schemas/models.schema.json) lists supported fields. Regenerate it after editing the model schemas with `npm run generate:schemas --workspace packages/coding-agent` in the repository root. See [catalog generation](../../ai/catalog/README.md) for built-in models.
