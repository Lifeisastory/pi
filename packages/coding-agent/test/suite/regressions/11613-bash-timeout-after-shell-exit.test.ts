import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { createBashTool } from "../../../src/core/tools/bash.ts";

/**
 * 回归测试，详见 https://github.com/earendil-works/pi/issues/11613
 *
 * Bash 工具除了等 Shell 退出，还要等待标准输出和标准错误管道关闭（#5303）。后台进程若继承这些管道并持续写入，
 * Shell 退出后工具仍会等待。之前超时时只报告 "Command timed out"，
 * 丢失了 Shell 已结束及其真实退出码的信息。现在应同时报告两者。
 *
 * 仅在 Unix 上运行。Windows 上一旦 Shell 的 PID 消失，超时处理就无法终止其后台进程。
 * 工具会一直等到输出暂停，导致此测试挂起。
 */
describe.skipIf(process.platform === "win32")("issue #11613 bash timeout after the shell exited", () => {
	const bashTool = createBashTool(tmpdir());

	async function runExpectingTimeout(command: string, timeout: number): Promise<string> {
		const error = await bashTool.execute("test-11613", { command, timeout }).then(
			() => undefined,
			(err: unknown) => err,
		);
		expect(error).toBeInstanceOf(Error);
		return (error as Error).message;
	}

	it("reports the shell's exit code when background processes kept writing until the timeout", async () => {
		// 由单个进程定时写入。在负载较高的 macOS 上，
		// Shell 循环每次启动一个 `sleep` 的耗时可能超过 Shell 退出后的 100 毫秒输出等待期，导致工具过早返回。
		const ticker = `"${process.execPath}" -e "setInterval(() => console.log('tick'), 20)"`;
		const message = await runExpectingTimeout(`${ticker} & sleep 0.2; echo boom >&2; exit 3`, 1);
		expect(message).toContain("boom");
		expect(message).toMatch(
			/Command timed out after 1 seconds\. The shell exited with code 3 after 0\.\d seconds, but background processes it started kept writing output until the timeout\.$/,
		);
	});

	it("keeps the plain timeout message when the shell was still running at the deadline", async () => {
		const message = await runExpectingTimeout("echo started; sleep 30", 0.3);
		expect(message).toMatch(/started\s+Command timed out after 0\.3 seconds$/);
	});
});
