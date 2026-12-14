import { describe, expect, it } from "vitest";
import { type CustomEntry, SessionManager } from "../../src/core/session-manager.ts";

describe("SessionManager.saveCustomEntry", () => {
	it("saves custom entries in chronological order", () => {
		const session = SessionManager.inMemory();

		// 保存一条消息。
		const msgId = session.appendMessage({ role: "user", content: "hello", timestamp: 1 });

		// 保存自定义记录。
		const customId = session.appendCustomEntry("my_data", { foo: "bar" });

		// 再保存一条消息。
		const msg2Id = session.appendMessage({
			role: "assistant",
			content: [{ type: "text", text: "hi" }],
			api: "anthropic-messages",
			provider: "anthropic",
			model: "test",
			usage: {
				input: 1,
				output: 1,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 2,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
			stopReason: "stop",
			timestamp: 2,
		});

		// 记录列表中应包含自定义记录。
		const entries = session.getEntries();
		expect(entries).toHaveLength(3);

		const customEntry = entries.find((e) => e.type === "custom") as CustomEntry;
		expect(customEntry).toBeDefined();
		expect(customEntry.customType).toBe("my_data");
		expect(customEntry.data).toEqual({ foo: "bar" });
		expect(customEntry.id).toBe(customId);
		expect(customEntry.parentId).toBe(msgId);

		// 消息和元数据共用同一个序列。
		const path = session.getEntries();
		expect(path).toHaveLength(3);
		expect(path[0].id).toBe(msgId);
		expect(path[1].id).toBe(customId);
		expect(path[2].id).toBe(msg2Id);

		// buildSessionContext 应能正常工作，生成消息列表时跳过自定义元数据记录。
		const ctx = session.buildSessionContext();
		expect(ctx.messages).toHaveLength(2); // 只保留消息记录。
	});
});
