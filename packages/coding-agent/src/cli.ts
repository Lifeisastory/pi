#!/usr/bin/env node
import { ProcessTerminal, TuiAltScreen } from "@earendil-works/pi-tui";
import { runAuthCommand } from "./cli/auth.ts";
import { runLocalCli } from "./cli/local.ts";
import { killTrackedDetachedChildren } from "./utils/shell.ts";

// npm workspace scripts start in the package directory, even when invoked from another project.
if (process.env.npm_lifecycle_event === "local" && process.env.INIT_CWD) process.chdir(process.env.INIT_CWD);

const controller = new AbortController();
const interrupt = (signal: NodeJS.Signals) => {
	process.exitCode = signal === "SIGINT" ? 130 : signal === "SIGHUP" ? 129 : 143;
	controller.abort();
	killTrackedDetachedChildren();
};
const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
for (const signal of signals) process.on(signal, interrupt);
process.once("exit", killTrackedDetachedChildren);
try {
	const args = process.argv.slice(2);
	if (args[0] === "auth") process.exitCode = await runAuthCommand(args, controller);
	else
		await runLocalCli(args, {
			cwd: process.cwd(),
			input: process.stdin,
			output: process.stdout,
			error: process.stderr,
			terminal: !!process.stdin.isTTY && !!process.stderr.isTTY,
			screen:
				process.stdout.isTTY && process.stdin.isTTY && process.stderr.isTTY && process.env.TERM !== "dumb"
					? () => new TuiAltScreen(new ProcessTerminal(), true)
					: undefined,
			signal: controller.signal,
		});
} catch (error) {
	if (!controller.signal.aborted) {
		console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
		process.exitCode = 1;
	}
} finally {
	for (const signal of signals) process.off(signal, interrupt);
	killTrackedDetachedChildren();
}
