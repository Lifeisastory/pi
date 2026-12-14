# Interactive terminal

Run `./pi-test.sh` or `.\pi-test.ps1` from the repository root after [configuring a model](configuration.md). With no prompt and all three streams connected to a terminal, Pi opens a full-screen editor. Use `--plain` to keep the line prompt. A positional prompt, `-p`, redirected streams or `TERM=dumb` also bypass the full-screen interface.

## Work on code

1. Type `/help` to see commands and keys. Use Tab to complete a command or file. Use the arrow keys and Enter to choose from a list.
2. Try `Review @README.md and compare it with @packages/coding-agent/README.md`. Enter submits the task. Ctrl+J adds a line. Shift+Enter also works when your terminal distinguishes it from Enter.
3. Watch the reply stream as Markdown. Code fences have basic highlighting. Pi displays thinking text only when the provider returns it unredacted. Tool calls show their key arguments, progress when available, elapsed time and a result preview. Successful edits include a colored diff.
4. While the model is working, submit plain text to steer the next turn. Wait for the task to finish before sending file references or running commands. Ctrl+C interrupts a running task. When idle, it clears the draft or exits if the editor is empty.
5. Run `/diff` or `/diff packages/coding-agent` to inspect local changes. Page Up and Page Down scroll. Esc closes the panel or cancels a selection. Use ↑ and ↓ in the editor for input history.

## File references

Begin a reference at the start of the input or after whitespace. Use `@"src/file name.ts"` for spaces. With `fd` available, Pi searches recursively for suggestions. Otherwise complete one directory at a time.

Each prompt can attach up to 16 distinct regular UTF-8 text files totaling 128 KiB. Paths must resolve inside the working directory, including after following symlinks. For larger files, ask the agent to read a range. If a reference fails, correct the draft and submit again.

The file contents go to the model and are recorded in persisted sessions. Review paths before sending. Plain mode, pipes and single prompts pass `@file` literally.

## Commands

| Command | Behavior |
| --- | --- |
| `/help` | Show commands and shortcuts. |
| `/model [provider/id]` | Choose an available model or switch directly. |
| `/thinking [level]` | Choose a level supported by the current model. |
| `/new` | Start a fresh session with the current model and thinking level. |
| `/resume [file.jsonl]` | Select a saved session for this directory or open an existing file by path. |
| `/clear` | Clear the display. The conversation and session file remain intact. |
| `/compact` | Ask the current model to [summarize older messages](compaction.md). This can incur charges. |
| `/context` | Show the estimated context size and model limit. |
| `/usage` | Show session token counts and costs grouped by model, tools and summaries. |
| `/status` | Show the active model, working directory, session file, tools and usage. |
| `/diff [path]` | View tracked changes and untracked names under the current directory or a literal path. |
| `/exit` | Interrupt any active request and leave the terminal. |

The diff panel reads Git locally. It combines staged and unstaged changes against HEAD and lists up to 40 untracked paths without reading their contents. Each Git call has a 2 MiB output limit. Narrow the path if necessary. The panel never sends the diff to the model.

The footer shows the estimated context percentage and cumulative usage. Cost depends on provider reporting and configured prices. Missing price information can produce a zero estimate.
