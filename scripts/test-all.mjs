// Run Vitest and the Node script tests concurrently, then print the script results.
import { spawn } from "node:child_process";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");

const suites = [
	{ name: "scripts", cwd: root, args: ["--test", "scripts/*.test.mjs", "scripts/*.test.ts"] },
];

const buffered = suites.map(({ name, cwd, args }) => {
	const output = [];
	const child = spawn(process.execPath, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
	child.stdout.on("data", (chunk) => output.push(chunk));
	child.stderr.on("data", (chunk) => output.push(chunk));
	return { name, output, code: exitCode(child) };
});

const vitest = spawn(
	process.execPath,
	[join(root, "node_modules/vitest/dist/cli.js"), "--run", ...process.argv.slice(2)],
	{ cwd: root, stdio: "inherit" },
);
let failed = (await exitCode(vitest)) !== 0;

for (const { name, output, code } of buffered) {
	const status = await code;
	process.stdout.write(`\n${name} (node:test): ${status === 0 ? "passed" : "FAILED"}\n`);
	process.stdout.write(Buffer.concat(output));
	if (status !== 0) failed = true;
}
process.exitCode = failed ? 1 : 0;

/** The exit code of `child` once it ended (1 when a signal ended it). */
function exitCode(child) {
	return new Promise((resolve) => child.on("close", (code) => resolve(code ?? 1)));
}
