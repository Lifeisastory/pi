import type * as childProcess from "node:child_process";
import { tmpdir } from "node:os";
import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ spawn: vi.fn() }));

vi.mock("child_process", async (importOriginal) => ({
	...(await importOriginal<typeof childProcess>()),
	spawn: mocks.spawn,
}));

vi.mock("../src/utils/tools-manager.ts", () => ({
	ensureTool: async () => "rg",
}));

import { createGrepTool } from "../src/core/tools/grep.ts";
import type { ToolExecutionContext } from "../src/tools.ts";

describe("grep abort before ripgrep starts", () => {
	it("does not start ripgrep after an abort while it looks up the path's spellings", async () => {
		const controller = new AbortController();
		const def = createGrepTool(tmpdir(), {
			operations: {
				isDirectory: async () => {
					controller.abort();
					throw Object.assign(new Error("missing"), { code: "ENOENT" });
				},
			},
		});
		await expect(
			def.execute("call-1", { pattern: "a", path: "meeting\u3000notes" }, controller.signal, undefined, {
				cwd: tmpdir(),
			} as ToolExecutionContext),
		).rejects.toThrow("Operation aborted");
		expect(mocks.spawn).not.toHaveBeenCalled();
	});
});
