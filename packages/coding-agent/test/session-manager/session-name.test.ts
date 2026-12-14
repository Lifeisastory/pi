import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SessionManager } from "../../src/core/session-manager.ts";

// #11567：状态栏每帧读取会话名称。查找时应缓存结果，只遍历新增记录。
describe("SessionManager.getSessionName", () => {
	it("follows names appended after the answer was kept", () => {
		const session = SessionManager.inMemory();
		expect(session.getSessionName()).toBeUndefined();

		session.appendModelChange("anthropic", "claude");
		expect(session.getSessionName()).toBeUndefined();

		session.appendSessionInfo("first");
		expect(session.getSessionName()).toBe("first");

		session.appendModelChange("anthropic", "claude-2");
		expect(session.getSessionName()).toBe("first");

		// 空名称用于清除标题。
		session.appendSessionInfo("  ");
		expect(session.getSessionName()).toBeUndefined();

		session.appendSessionInfo("second");
		session.appendModelChange("anthropic", "claude-3");
		expect(session.getSessionName()).toBe("second");
	});

	it("starts over when the session is replaced", () => {
		const dir = mkdtempSync(join(tmpdir(), "pi-session-name-"));
		try {
			// 直接写入带名称的会话文件。通过接口新建的会话会延迟到之后才写文件。
			const file = join(dir, "named.jsonl");
			const header = {
				type: "session",
				version: 3,
				id: "named-session",
				timestamp: new Date().toISOString(),
				cwd: dir,
			};
			const info = {
				type: "session_info",
				id: "a1",
				parentId: null,
				timestamp: new Date().toISOString(),
				name: "named",
			};
			writeFileSync(file, `${JSON.stringify(header)}\n${JSON.stringify(info)}\n`);

			const session = SessionManager.inMemory(dir);
			session.appendModelChange("anthropic", "claude");
			expect(session.getSessionName()).toBeUndefined();
			session.setSessionFile(file);
			expect(session.getSessionName()).toBe("named");
			session.newSession();
			expect(session.getSessionName()).toBeUndefined();
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
