# Pi code agent

This fork of [Pi](https://github.com/earendil-works/pi) focuses on editing and verifying code in a local working directory. The CLI supports single prompts, line-oriented interaction, interruptions, automatic context compaction, and JSONL session recovery. It can run shell commands and write files with your user's permissions. Use a trusted checkout or an isolated environment.

## Run from source

Use Node.js 22.19 or newer. From the repository root, install dependencies, load the model data from models.dev and the local catalog, and check the command line.

```sh
npm ci --ignore-scripts
npm run hydrate:model-data
npm run --silent local --workspace packages/coding-agent -- --help
```

After [configuring an API key](packages/coding-agent/README.md#models-and-api-keys), start a session with `./pi-test.sh` or `.\pi-test.ps1` on Windows. See the [CLI and SDK guide](packages/coding-agent/README.md) for examples.

## Source layout

| Package | Responsibility |
| --- | --- |
| [coding-agent](packages/coding-agent) | CLI, local tools, project instructions, linear sessions and automatic compaction |
| [agent](packages/agent) | Model and tool loop, event stream, cancellation and hooks |
| [ai](packages/ai) | Models, providers, authentication and streaming |
| [schema](packages/schema) | Schema construction and validation |
| [telemetry](packages/telemetry) | Tracing interfaces |

Run `npm run check` for formatting, dependency, type and entry point checks. Read the [refactoring plan](_DOCS/REFACTOR-PLAN.md) for the migration status and targeted offline tests.

## License

MIT
