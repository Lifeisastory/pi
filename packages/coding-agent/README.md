# Pi coding agent

The `pi` command runs a local coding session. It reads project instructions, searches files with `grep`, `find` and `ls`, edits with `read`, `write` and `edit`, and runs PowerShell on Windows or Bash on other platforms. The shell runs with your permissions. Use a trusted working directory.

## CLI

For a source checkout, use `./pi-test.sh` or `.\pi-test.ps1` from the repository root in place of `pi`.

```sh
pi auth --help
pi --list-models
pi --model provider/id -p "Explain how tests are organized"
pi --continue
pi --no-session --shell bash
```

Replace `provider/id` with an available model. Sign in using `pi auth login <provider>` or configure the provider's environment variable. User settings and credentials live under `~/.pi/agent` or `PI_CODING_AGENT_DIR`. The CLI reads global settings and project instructions. It ignores project-level settings.

With no prompt, enter one instruction per line. During a turn, type another line to steer or press Ctrl+C to interrupt. Use `/exit` to quit. Piped lines run in sequence. Replies go to stdout and tool progress goes to stderr. Use `--session file.jsonl` to open or create a specific session. Resume it from its original working directory.

## SDK

The package root exports `createCodingAgent`, `CodingSession`, `SessionManager`, `ModelRuntime`, `AuthStorage`, tools and compaction utilities. The narrower entry points are `./coding-session` and `./tools`.

```ts
import { createCodingAgent, ModelRuntime, SessionManager } from "@earendil-works/pi-coding-agent";

const runtime = await ModelRuntime.create({ allowModelNetwork: false });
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

Use `session.agent.subscribe` to observe events and the `loop` option to supply Agent hooks. Automatic context compaction is pending. The old `AgentSession` SDK, TUI, RPC, extension loader, MCP and CodeMode APIs have been removed.

## License

MIT

### Forks and the Google AI Ultra plan sign-in

pi's Google AI Ultra plan sign-in uses a Google OAuth client that Google approved for pi only (`PI_GOOGLE_AI_ULTRA_CLIENT` in [`packages/coding-agent/src/core/client-identity.ts`](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/src/core/client-identity.ts)). Forks and other apps built on pi's packages must register their own Google OAuth client and replace pi's. `@earendil-works/pi-ai` ships no client; see [OAuth Providers](https://github.com/earendil-works/pi/blob/main/packages/ai/README.md#oauth-providers) in its README.
