# Configuration

The CLI looks for files in `~/.pi/agent`. Set `PI_CODING_AGENT_DIR` to use another directory. The CLI reads global settings only. Project instructions are loaded separately.

| File | Purpose |
| --- | --- |
| `settings.json` | Model selection, custom prompt, tool and request options |
| [`models.json`](models-configuration.md) | Compatible endpoints and model overrides |
| `auth.json` | API keys saved with `pi auth login` |
| [`sessions/`](sessions.md) | Session histories grouped by working directory |

## Example settings.json

```json
{
  "defaultProvider": "deepseek",
  "defaultModel": "deepseek-flash",
  "customPrompt": "Inspect existing conventions and run the relevant tests after edits.",
  "images": { "autoResize": true, "blockImages": false },
  "compaction": { "enabled": true }
}
```

Use `pi --list-models` to see models available with your current credentials. An explicit `--model provider/id` takes priority over a restored model and the global default. If the saved model is unavailable, specify another with `--model`.

The CLI uses an explicit thinking level from the selected model argument first, then a saved level, then `modelThinkingLevels["provider/id"]` or `defaultThinkingLevel`. In the [interactive terminal](terminal.md), `/model` and `/thinking` change the current session without rewriting defaults. The model can limit the available levels. For token budgets see [automatic compaction](compaction.md).

## Project instructions

Pi reads instructions from the agent directory, then from ancestors down to the working directory. In each directory the first available file wins, in this order.

1. `AGENTS.override.md`
2. `AGENTS.md` or `AGENTS.MD`
3. `CLAUDE.md` or `CLAUDE.MD`

A custom prompt replaces the default preamble. Tool guidelines and project instructions still apply. Resuming a session reloads these instructions. Review them before using a new checkout.

## Tools and storage

The default shell is PowerShell on Windows and Bash elsewhere. Use `--shell bash` or `--shell powershell` to select one. The `shellPath` and `shellCommandPrefix` settings configure Bash. The CLI passes `retry.provider` options to the model runtime.

Set `PI_CODING_AGENT_SESSION_DIR` to store sessions in a different location. Set `PI_OFFLINE=1` to prevent tool downloads. It does not disable provider requests. The [source launchers](../../../README.md#run-from-source) also support `--no-env`.
