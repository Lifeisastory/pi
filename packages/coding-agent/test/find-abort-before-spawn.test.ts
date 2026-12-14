import type * as childProcess from "node:child_process";
import { tmpdir } from "node:os";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	controller: new AbortController(),
	spawn: vi.fn(),
}));

vi.mock("child_process", async (importOriginal) => ({
	...(await importOriginal<typeof childProcess>()),
	spawn: mocks.spawn,
}));

vi.mock("../src/utils/tools-manager.ts", () => ({
	ensureTool: async () => "fd",
}));

// 在 find 向搜索路径上级查找 .git 目录时中止。
vi.mock("../src/core/tools/path-utils.ts", async (importOriginal) => ({
	...(await importOriginal<typeof pathUtils>()),
	pathExists: async (filePath: string) => {
		if (!filePath.endsWith(".git")) return true;
		mocks.controller.abort();
		return false;
	},
}));

import { createFindTool } from "../src/core/tools/find.ts";
import type * as pathUtils from "../src/core/tools/path-utils.ts";

describe("find abort before fd starts", () => {
	beforeEach(() => {
		mocks.controller = new AbortController();
		mocks.spawn.mockClear();
	});

	it("does not start fd after an abort during the .git lookup", async () => {
		const def = createFindTool(tmpdir());
		const ctx = {} as Parameters<typeof def.execute>[4];
		await expect(def.execute("call-1", { pattern: "*.ts" }, mocks.controller.signal, undefined, ctx)).rejects.toThrow(
			"Operation aborted",
		);
		// 请求被拒绝后，等待 execute() 的剩余逻辑运行。
		await new Promise((resolve) => setTimeout(resolve, 10));
		expect(mocks.spawn).not.toHaveBeenCalled();
	});
});
