# The coding agent loop

The [CLI](../src/cli/local.ts) selects the model, credentials, working directory and session. [createCodingAgent](../src/coding-session.ts) restores history, builds the system prompt, creates the local tools and connects the [Agent](../../agent/src/agent.ts) to a streaming model function.

The [terminal controller](../src/cli/tui/index.ts) handles commands, resolves file references and forwards prompts to the same coding session as plain mode. The [transcript](../src/cli/tui/view.ts) renders message and tool events. Viewing a diff does not start an agent turn. Manual compaction uses the same summarizer as the automatic check.

## One task

For a request to fix a failing test, the [loop](../../agent/src/agent-loop.ts) might run these turns.

| Turn | Assistant output | Result added to the conversation |
| --- | --- | --- |
| 1 | Calls `grep` and `read` | Matching lines and file contents |
| 2 | Calls `edit` | The applied change or a tool error |
| 3 | Calls the shell to run the test | Command output and status |
| 4 | Explains the fix | Final text |

The model chooses the calls. The default loop does not require these stages or enforce verification. The repeated choice of an action based on earlier observations resembles ReAct. No particular text format for reasoning is required.

## Where to customize behavior

Pass hooks through the `loop` option of [createCodingAgent](../README.md#sdk).

| Hook | Timing and use |
| --- | --- |
| `prepareRequest` | Runs before each conversational request, after the coding session checks for [compaction](compaction.md). It can change context, model or thinking level. |
| `transformContext` | Transforms messages before conversion for the provider. |
| `beforeToolCall` | Receives validated arguments. It can block a call before execution. |
| `afterToolCall` | Inspects or changes a result before the loop finalizes it. |
| `finishTurn` | Runs after the assistant and tool results. It can end the run or request another turn. |
| `prepareNextTurn` | Runs only when another turn has already been scheduled. It can supply the next context and messages. |

Tool results normally cause a follow-up request. Steering can add input while a task is running. The loop checks queued follow-ups when it would otherwise stop. An explicit continuation guarantees one next request on a normal turn. It does not add another request when one is already scheduled. An error or cancellation ends the run.

The session records completed user, assistant and tool-result messages as [JSONL](session-format.md). For experiments, start with the [offline coding session tests](../test/suite/coding-session.test.ts) and [loop tests](../../agent/test/agent-loop.test.ts).
