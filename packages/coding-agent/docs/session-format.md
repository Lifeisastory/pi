# Linear session format

Pi stores UTF-8 JSON Lines. The first record has type `session`, version `3`, a session `id`, a `timestamp` and a working directory `cwd`. Entries follow in chronological order. Every entry has a unique `id`, a `timestamp` and a `parentId`. The first parent is `null`. Each later parent must equal the preceding entry ID.

| Record | Meaning |
| --- | --- |
| `message` | A transcript message, including assistant tool calls and their results |
| `model_change`, `thinking_level_change` | Model selection and reasoning level |
| `compaction` | Summary and `firstKeptEntryId`, with optional file details and usage |
| `usage` | Usage accounting |
| `session_info`, `custom` | Metadata outside the model context |
| `custom_message` | A custom message included in the context |

[SessionManager](../src/core/session-manager.ts) validates the chain before resuming. Repeated IDs, broken links, branches, unknown entry types and invalid summary boundaries prevent resume. There is no migration or branch selection.

[Compaction](compaction.md) appends a record. On replay the newest summary precedes the retained messages starting at `firstKeptEntryId`. If that ID is the summary's own ID, only messages written afterwards follow it. Earlier summaries are skipped. Pi keeps the original messages on disk.
