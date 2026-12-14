# Context compaction

The coding session checks the context before the first model request and again after tool execution. Compaction is enabled by default. It uses the current model and stream function for additional summary requests, which can incur charges.

In the [terminal](terminal.md), `/context` reports the current estimate. Use `/compact` to request a summary before the threshold, even when automatic compaction is disabled. For short histories Pi can reduce the recent-message budget to find a valid cut. If there is no safe cut, the command leaves the history unchanged. Ctrl+C cancels a pending summary.

## Configuration

Set global options in `~/.pi/agent/settings.json` or the directory selected by `PI_CODING_AGENT_DIR`. The [SDK](../README.md#sdk) accepts the same options on `createCodingAgent`.

```json
{
  "customPrompt": "Inspect the project before editing. Verify each change.",
  "compaction": {
    "enabled": true,
    "reserveTokens": 4000,
    "keepRecentTokens": 2000
  }
}
```

- `enabled` can be set to `false` to disable automatic summaries.
- `reserveTokens` defaults to the smaller of 16,384 and one quarter of the model context window.
- `keepRecentTokens` defaults to the smaller of 20,000 and one third of the window.

Both budgets must be non-negative integers with a sum below the context window. Defaults round down. The example assumes a window larger than 6,000 tokens.

## What happens during a long task

1. Pi estimates context size from the latest valid assistant usage since the last summary and the messages after that reply. With no current usage, Pi estimates the entire active context from its contents.
2. When the estimate exceeds the window minus the reserve, Pi looks for an older prefix to summarize. The recent budget is a target. Pi keeps tool calls together with their results. A single oversized message or tool exchange may still exceed the window.
3. Pi combines prior progress with the older messages and tracks read and modified files. A cut inside a turn can require a separate summary of the beginning of that turn. Cancelled, incomplete or empty summaries are discarded.
4. Pi appends a [checkpoint](session-format.md) and sends the summary and retained messages with the current system instructions and tools. A custom `loop.prepareRequest` sees the resulting context.

[Resuming](sessions.md) uses the latest checkpoint. Compaction leaves the full history in the session file, so it does not remove sensitive data or reduce the file size.
