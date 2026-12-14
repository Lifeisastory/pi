# Pi code agent

This fork of [Pi](https://github.com/earendil-works/pi) focuses on editing and verifying code in a local working directory. The CLI supports an [interactive terminal](packages/coding-agent/docs/terminal.md), plain text, single prompts, automatic context compaction and JSONL session recovery. It can run shell commands and write files with your user's permissions. Use a trusted checkout or an isolated environment.

## Run from source

Use Node.js 22.19 or newer. From the repository root, install dependencies, load the model data from models.dev and the local catalog, and check the command line.

```sh
npm ci --ignore-scripts
npm run hydrate:model-data
npm run check:model-data
npm run --silent local --workspace packages/coding-agent -- --help
```

After [configuring an API key](packages/coding-agent/README.md#models-and-api-keys), start a session with `./pi-test.sh` or `.\pi-test.ps1` on Windows. Enter `/help` for commands, use `@README.md` to attach a file, and open `/diff` to inspect local changes. Use `--plain` for a line prompt. See the [CLI and SDK guide](packages/coding-agent/README.md) for examples.

The source launchers use the current directory as the project. You can run them by absolute path from another checkout. The `--no-env` launcher option ignores the three built-in providers' API keys from the environment. Pi can still read `auth.json` and `models.json`. For an isolated configuration, point `PI_CODING_AGENT_DIR` at an empty directory.

For offline tool tests, put `rg` (ripgrep) and `fd` on `PATH`. On Windows, also include Git Bash for the Bash tests. `PI_OFFLINE=1` disables automatic tool downloads. It does not disable model requests.

## Follow a coding task

1. [Set a default model and project instructions](packages/coding-agent/docs/configuration.md).
2. Start a task with `./pi-test.sh -p "Find the tests for the edit tool"` or use `.\pi-test.ps1` on Windows. A real prompt uses the configured model and may incur charges.
3. [Resume the session](packages/coding-agent/docs/sessions.md) with `--continue`. Long tasks use [automatic compaction](packages/coding-agent/docs/compaction.md).
4. To customize the loop, start with [the request and tool lifecycle](packages/coding-agent/docs/how-pi-works.md) and the [Agent hooks](packages/agent/README.md#request-preparation-and-turn-finalization).

## Source layout

| Package | Responsibility |
| --- | --- |
| [coding-agent](packages/coding-agent) | Terminal UI, plain CLI, local tools, project instructions, linear sessions and compaction |
| [agent](packages/agent) | Model and tool loop, event stream, cancellation and hooks |
| [ai](packages/ai) | Models, providers, authentication and streaming |
| [schema](packages/schema) | Schema construction and validation |
| [telemetry](packages/telemetry) | Tracing interfaces |

The five npm workspaces are private to this fork. Follow the [development guide](CONTRIBUTING.md) to check dependencies, run targeted tests and verify source changes. Read the [refactoring plan](_DOCS/REFACTOR-PLAN.md) for the migration status and targeted offline tests.

## License

[MIT](LICENSE)
