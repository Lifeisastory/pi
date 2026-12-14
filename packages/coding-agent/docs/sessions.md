# Sessions

By default, Pi keeps one chronological [JSONL history](session-format.md) per session under the agent directory, grouped by working directory. Use these commands from the same project directory.

```sh
pi --session work.jsonl -p "Inspect the test suite"
pi --session work.jsonl -p "Add the missing case"
pi --continue
pi --no-session
```

- `--session` opens or creates the named file. A custom path outside the default session directory should be reopened by path.
- `--continue` opens the most recent session for the current directory, or starts one if there is no match.
- `--no-session` keeps the history in memory. [Automatic compaction](compaction.md) still applies.

In the [terminal](terminal.md), `/status` shows the session path. `/resume` lists sessions for this directory and `/resume work.jsonl` opens an existing file. `/new` starts a separate history. In memory-only mode, new sessions stay in memory and disk recovery is disabled. `/clear` only clears the display. Recovery displays up to 80 recent messages from the active context.

The CLI restores the saved model and thinking level and reloads current project instructions and tools. Use `--model provider/id` to switch if the original model is unavailable.

Linear v3 files from P4 and P5 are supported. Pi rejects branched histories and older formats without converting them. Keep the original file and start a separate session if the history is unsupported.

For the SDK, pass `SessionManager.open(path)`, `SessionManager.continueRecent(cwd)` or `SessionManager.inMemory(cwd)` as the `sessionManager` option to [createCodingAgent](../README.md#sdk). The SDK caller supplies the model and stream function.
