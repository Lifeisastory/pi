# Pi coding agent

The `pi` command runs a local coding session. It reads project instructions, searches files with `grep`, `find` and `ls`, edits with `read`, `write` and `edit`, and runs PowerShell on Windows or Bash on other platforms. The shell runs with your permissions. Use a trusted working directory.

See the [documentation index](docs/index.md) for settings, session storage and the agent loop.

## CLI

For a source checkout, use `./pi-test.sh` or `.\pi-test.ps1` from the repository root in place of `pi`.

```sh
pi
pi --plain
pi auth --help
pi --list-models
pi --model provider/id -p "Explain how tests are organized"
pi --continue
pi --no-session --shell bash
```

Replace `provider/id` with an available model. User settings and credentials live under `~/.pi/agent` or `PI_CODING_AGENT_DIR`. The CLI reads global settings and project instructions. It ignores project-level settings.

With no prompt in a terminal, Pi opens the [interactive editor](docs/terminal.md). Type `/help` to list commands. Use `@path` to attach a file, `/model` to switch models and `/diff` to inspect local changes. Submit text during a turn to steer, press Ctrl+C to interrupt and use `/exit` to quit.

Use `--plain` for one instruction per line. Piped lines run in sequence. In plain mode and single requests, replies go to stdout and tool progress goes to stderr. Only the interactive editor expands file references and supports the command menu. The line prompt also understands `/exit`.

Use `--session file.jsonl` to open or create a specific session. Resume it from its original working directory. [Session recovery](docs/sessions.md) supports linear v3 histories from P4 and P5. Files containing branches are rejected.

The CLI loads `AGENTS.md` and an optional `customPrompt` from global `settings.json`. It does not load Skills. [Automatic compaction](docs/compaction.md) can make additional model requests to summarize older messages. To disable it, set `"compaction": { "enabled": false }` in the same file.

## Models and API keys

Run `pi auth login deepseek`, `pi auth login openai` or `pi auth login anthropic` to enter an API key privately. The CLI stores it in `auth.json`. You can also set `DEEPSEEK_API_KEY`, `OPENAI_API_KEY` or `ANTHROPIC_API_KEY`. Use `pi auth check --provider deepseek --json` to check local configuration. This does not test access to the remote service. `pi auth logout deepseek` removes the stored key. Legacy OAuth credentials are ignored.

The runtime uses the bundled catalog and local configuration. It does not fetch a remote catalog or read the old catalog cache. Use `models.json` in the agent directory for compatible endpoints. The following example switches the built-in OpenAI models from Responses to Chat Completions and adds a custom DeepSeek model ID. Replace the example host with your trusted endpoint before use.

```json
{
  "providers": {
    "openai": {
      "baseUrl": "https://example.test/v1",
      "api": "openai-completions",
      "apiKey": "$PROXY_API_KEY"
    },
    "deepseek": {
      "baseUrl": "https://api.deepseek.com",
      "api": "openai-completions",
      "apiKey": "$DEEPSEEK_API_KEY",
      "models": [{ "id": "deepseek-v4-flash" }]
    }
  }
}
```

| API | Example base URL | Request path |
| --- | --- | --- |
| `openai-completions` | `https://example.test/v1` | `/v1/chat/completions` |
| `openai-responses` | `https://example.test/v1` | `/v1/responses` |
| `anthropic-messages` | `https://example.test` | `/v1/messages` |

The Anthropic SDK adds `/v1/messages` to the base URL. Check the [configuration schema](schemas/models.schema.json) for per-model options.

## SDK

The package root exports `createCodingAgent`, `CodingSession`, `SessionManager`, `ModelRuntime`, `AuthStorage`, tools and compaction utilities. The narrower entry points are `./coding-session` and `./tools`.

```ts
import { createCodingAgent, ModelRuntime, SessionManager } from "@earendil-works/pi-coding-agent";

const runtime = await ModelRuntime.create();
try {
    const [model] = await runtime.getAvailable();
    if (!model) throw new Error("Configure a provider first");
    const session = createCodingAgent({
        model,
        sessionManager: SessionManager.inMemory(process.cwd()),
        streamFn: (model, context, options) => runtime.streamSimple(model, context, options),
    });
    try {
        await session.prompt("Describe this project");
        console.log(session.agent.state.messages.at(-1));
    } finally {
        await session.dispose();
    }
} finally {
    await runtime.dispose();
}
```

Use `session.agent.subscribe` to observe events and the `loop` option to supply Agent hooks. Pass `customPrompt` and `compaction` to `createCodingAgent` to configure the session. The `prepareRequest` hook receives the context after automatic compaction. The lightweight terminal is a CLI client of this SDK. The old `AgentSession` SDK, extension host, RPC, MCP and CodeMode APIs remain removed.

## License

MIT
