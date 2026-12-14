# Running Pi safely

The coding agent runs with the permissions of the user who starts it. Its tools can read and write files, start processes and access the network. The working directory sets the starting point for relative paths. It does not restrict access to other paths.

- Use trusted projects, configuration and model endpoints. Review instructions in the agent directory and parent directories as well as the current project.
- For untrusted inputs, use an isolated account, container or VM with only the files, credentials and network access needed for the task.
- The active model can receive prompts, file contents, tool output and history for summaries. Session files can contain the same data. Compaction retains the original records. Use `--no-session` for in-memory history.
- In the [interactive terminal](packages/coding-agent/docs/terminal.md), `@path` attaches the full text when you submit. Avoid referencing secrets. `/diff` reads local Git output for display only. `/clear` leaves the context and session file intact.
- Protect the agent directory, including `auth.json` and `models.json`. Credential settings may reference environment variables or execute commands. The source launchers' `--no-env` option does not disable file-based credentials or isolate shell tools.
- Keep dependency installation scripts disabled during local setup. See [development instructions](CONTRIBUTING.md).

## Reporting a vulnerability

Use private vulnerability reporting on the affected repository if enabled, or contact its maintainer privately. Include the affected commit, a minimal reproduction and the impact. Remove credentials and private session data. Avoid public disclosure of sensitive details.
