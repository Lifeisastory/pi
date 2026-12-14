// 并发运行 Vitest 和 Node 脚本测试，随后输出脚本测试结果。
import { spawn } from "node:child_process";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");

const suites = [
	{ name: "scripts", cwd: root, args: ["--test", "scripts/*.test.mjs"] },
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

/** 返回子进程 `child` 结束时的退出码。因信号结束时返回 1。 */
function exitCode(child) {
	return new Promise((resolve) => child.on("close", (code) => resolve(code ?? 1)));
}
