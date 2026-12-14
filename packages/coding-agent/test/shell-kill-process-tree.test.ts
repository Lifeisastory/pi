import type * as ChildProcess from "node:child_process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { killProcessTree, killTrackedDetachedChildren, trackDetachedChildPid } from "../src/utils/shell.ts";

const { spawnMock, spawnSyncMock } = vi.hoisted(() => ({
	spawnMock: vi.fn(),
	spawnSyncMock: vi.fn(),
}));

vi.mock("child_process", async (importOriginal) => ({
	...(await importOriginal<typeof ChildProcess>()),
	spawn: spawnMock,
	spawnSync: spawnSyncMock,
}));

const platformDescriptor = Object.getOwnPropertyDescriptor(process, "platform");

// #11252 回归测试。先暂停再终止的逻辑仅用于 macOS，暂停失败仍须继续尝试终止。
describe("killProcessTree", () => {
	beforeEach(() => {
		Object.defineProperty(process, "platform", { configurable: true, value: "darwin" });
		vi.spyOn(process, "kill").mockReturnValue(true);
	});

	afterEach(() => {
		vi.restoreAllMocks();
		if (platformDescriptor) Object.defineProperty(process, "platform", platformDescriptor);
	});

	it("stops the macOS process group before killing it without resuming it", () => {
		killProcessTree(1234);

		expect(vi.mocked(process.kill).mock.calls).toEqual([
			[-1234, "SIGSTOP"],
			[-1234, "SIGKILL"],
		]);
	});

	it("still kills the group when stopping fails", () => {
		vi.mocked(process.kill).mockImplementationOnce(() => {
			throw new Error("stop failed");
		});

		killProcessTree(1234);

		expect(vi.mocked(process.kill).mock.calls).toEqual([
			[-1234, "SIGSTOP"],
			[-1234, "SIGKILL"],
		]);
	});

	it("falls back to killing the shell when the group kill fails", () => {
		vi.mocked(process.kill).mockImplementation((pid, signal) => {
			if (pid < 0 && signal === "SIGKILL") throw new Error("group kill failed");
			return true;
		});

		killProcessTree(1234);

		expect(vi.mocked(process.kill).mock.calls).toEqual([
			[-1234, "SIGSTOP"],
			[-1234, "SIGKILL"],
			[1234, "SIGKILL"],
		]);
	});

	it("tolerates failure of both group signals and the fallback", () => {
		vi.mocked(process.kill).mockImplementation(() => {
			throw new Error("process no longer exists");
		});

		expect(() => killProcessTree(1234)).not.toThrow();
		expect(vi.mocked(process.kill).mock.calls).toEqual([
			[-1234, "SIGSTOP"],
			[-1234, "SIGKILL"],
			[1234, "SIGKILL"],
		]);
	});

	it("keeps Linux group termination unchanged", () => {
		Object.defineProperty(process, "platform", { configurable: true, value: "linux" });

		killProcessTree(1234);

		expect(vi.mocked(process.kill).mock.calls).toEqual([[-1234, "SIGKILL"]]);
	});
});

// 关闭流程在终止已追踪的 Shell 后立即退出。Windows 上异步 taskkill 曾因竞态失效，
// libuv 的作业对象先终止了 Shell，随后 taskkill /T 无法再找到其后代。
describe("killTrackedDetachedChildren", () => {
	afterEach(() => {
		vi.restoreAllMocks();
		spawnMock.mockReset();
		spawnSyncMock.mockReset();
		if (platformDescriptor) Object.defineProperty(process, "platform", platformDescriptor);
	});

	it("waits for one taskkill of all tracked trees on Windows", () => {
		Object.defineProperty(process, "platform", { configurable: true, value: "win32" });
		trackDetachedChildPid(1234);
		trackDetachedChildPid(5678);

		killTrackedDetachedChildren();

		expect(spawnMock).not.toHaveBeenCalled();
		expect(spawnSyncMock).toHaveBeenCalledTimes(1);
		expect(spawnSyncMock).toHaveBeenCalledWith(
			expect.stringMatching(/taskkill.exe$/),
			["/F", "/T", "/PID", "1234", "/PID", "5678"],
			expect.objectContaining({ timeout: 2000, windowsHide: true }),
		);

		killTrackedDetachedChildren();
		expect(spawnSyncMock).toHaveBeenCalledTimes(1);
	});

	it("kills each tracked process group on POSIX", () => {
		Object.defineProperty(process, "platform", { configurable: true, value: "linux" });
		vi.spyOn(process, "kill").mockReturnValue(true);
		trackDetachedChildPid(1234);

		killTrackedDetachedChildren();

		expect(spawnSyncMock).not.toHaveBeenCalled();
		expect(vi.mocked(process.kill).mock.calls).toEqual([[-1234, "SIGKILL"]]);
	});
});
