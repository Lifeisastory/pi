# Working on Pi

Use a trusted checkout and follow the [development rules](AGENTS.md). See [security considerations](SECURITY.md) before testing with real files or credentials.

## Local setup

Use Node.js 22.19 or newer. From the repository root run the following commands.

```sh
npm ci --ignore-scripts
npm run hydrate:model-data
npm run check:model-data
npm run check
```

Hydration reads models.dev and the local provider definitions. For changes to those definitions, see the [catalog guide](packages/ai/catalog/README.md). The CLI runs directly from TypeScript through `./pi-test.sh` or `.\pi-test.ps1`. It does not require a build.

## Checks and tests

`npm run check` formats source files and checks dependencies, TypeScript imports, entry points, the runtime install lock, types and browser imports. Review its edits before staging. Run `npm run test:scripts` separately for the engineering scripts.

For isolated tests on Unix, run `./test.sh`. For targeted tests use the following commands from the corresponding package directories. Put Git Bash on PATH for Windows Bash tests. File search tests need `rg` and `fd`.

```sh
cd packages/agent
node ../../node_modules/vitest/dist/cli.js --run test/agent-loop.test.ts test/agent.test.ts
cd ../coding-agent
node ../../node_modules/vitest/dist/cli.js --run test/suite/coding-session.test.ts test/suite/auto-compaction.test.ts test/local-cli.test.ts test/tui.test.ts test/chat-protocols.test.ts
```

The [terminal tests](packages/coding-agent/test/tui.test.ts) drive a simulated screen and a local model with no credentials. Git is required for the diff fixture. Use the [offline harness](packages/coding-agent/test/suite/harness.ts) to test model responses and tool calls without API keys. See the [refactoring plan](_DOCS/REFACTOR-PLAN.md) for additional regression tests.

## Dependency changes

Keep direct dependency versions exact. Regenerate the root lock with `npm install --package-lock-only --ignore-scripts` and the runtime dependency snapshot with `npm run install-lock:coding-agent`. Review both diffs and any install scripts. The snapshot uses registry URLs for internal package names. Install this fork from its root workspace.

CI runs checks and isolated tests on changes to `main` and `dev`. A separate workflow audits production dependencies. The workspace packages are private.
