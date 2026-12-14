# Pi code agent

This fork of [Pi](https://github.com/earendil-works/pi) focuses on editing and verifying code in a local working directory. The CLI supports single prompts, line-oriented interaction, interruptions, and JSONL session recovery. It can run shell commands and write files with your user's permissions. Use a trusted checkout or an isolated environment.

## Run from source

Use Node.js 22.19 or newer. From the repository root, install dependencies, fetch the pinned model data, and check the command line.

```sh
npm ci --ignore-scripts
npm run hydrate:model-data
npm run --silent local --workspace packages/coding-agent -- --help
```

After configuring a provider, start a session with `./pi-test.sh` or `.\pi-test.ps1` on Windows. See the [CLI and SDK guide](packages/coding-agent/README.md) for examples.

## Source layout

| Package | Responsibility |
| --- | --- |
| [coding-agent](packages/coding-agent) | CLI, local tools, project instructions, sessions and compaction utilities |
| [agent](packages/agent) | Model and tool loop, event stream, cancellation and hooks |
| [ai](packages/ai) | Models, providers, authentication and streaming |
| [schema](packages/schema) | Schema construction and validation |
| [telemetry](packages/telemetry) | Tracing interfaces |

Run `npm run check` for formatting, dependency, type and entry point checks. Read the [refactoring plan](_DOCS/REFACTOR-PLAN.md) for the migration status and targeted offline tests.

## License

MIT

### Forks and the Google AI Ultra plan sign-in

pi's Google AI Ultra plan sign-in uses a Google OAuth client that Google approved for pi only (`PI_GOOGLE_AI_ULTRA_CLIENT` in [`packages/coding-agent/src/core/client-identity.ts`](packages/coding-agent/src/core/client-identity.ts)). Forks and other apps built on pi's packages must register their own Google OAuth client and replace pi's. `@earendil-works/pi-ai` ships no client; see "OAuth Providers" in [`packages/ai/README.md`](packages/ai/README.md#oauth-providers).
