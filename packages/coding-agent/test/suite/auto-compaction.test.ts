import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { streamSimple } from "@earendil-works/pi-ai/compat";
import { describe, expect, it, vi } from "vitest";
import { createCodingAgent, SessionManager } from "../../src/coding-session.ts";
import { createHarness } from "./harness.ts";

const task = `Create sample.txt and then edit it. ${"background ".repeat(3200)}`;
const compaction = { reserveTokens: 4000, keepRecentTokens: 1 };

describe("automatic compaction", () => {
	it("keeps the last tool pair, edits a file and restores the checkpoint", async () => {
		const harness = createHarness();
		const cwd = harness.tempDir;
		const path = "sample.txt";
		const sessionDir = join(cwd, "sessions");
		const model = { ...harness.getModel(), contextWindow: 12000 };
		const agentDir = join(cwd, "config");
		const prepareRequest = vi.fn();
		const options = { model, agentDir, streamFn: streamSimple, compaction, loop: { prepareRequest } };
		const manager = SessionManager.create(cwd, sessionDir);
		const session = createCodingAgent({ ...options, sessionManager: manager });
		try {
			const summary = "Created sample.txt, now edit before to after.";
			harness.setResponses([
				fauxAssistantMessage(fauxToolCall("write", { path, content: "before" }, { id: "w" }), {
					stopReason: "toolUse",
				}),
				(context, request) => {
					expect(JSON.stringify(context.messages)).toContain("Create sample.txt");
					expect(request?.cacheRetention).toBe("none");
					return fauxAssistantMessage(summary);
				},
				(context) => {
					expect(context.messages.map((m) => m.role)).toEqual(["system", "user", "assistant", "toolResult"]);
					expect(context.messages[2]).toMatchObject({ content: [{ type: "toolCall", id: "w" }] });
					expect(context.messages[3]).toMatchObject({ toolCallId: "w" });
					expect(JSON.stringify(context.messages[1])).toContain(summary);
					return fauxAssistantMessage(
						fauxToolCall("edit", { path, edits: [{ oldText: "before", newText: "after" }] }, { id: "e" }),
						{ stopReason: "toolUse" },
					);
				},
				fauxAssistantMessage("done"),
			]);
			await session.prompt(task);
			expect(prepareRequest).toHaveBeenCalledTimes(3);
			expect(readFileSync(join(cwd, path), "utf8")).toBe("after");
			expect(manager.getEntries().filter((entry) => entry.type === "compaction")).toHaveLength(1);
			expect(session.agent.state.messages.slice(1)).toEqual(manager.buildSessionContext().messages);
			await session.dispose();
			writeFileSync(join(cwd, "AGENTS.md"), "Always verify edits");
			const resumed = createCodingAgent({
				...options,
				sessionManager: SessionManager.continueRecent(cwd, sessionDir),
			});
			try {
				expect(resumed.agent.state.systemPrompt).toContain("Always verify edits");
				expect(resumed.agent.state.messages.slice(1)).toEqual(session.agent.state.messages.slice(1));
				harness.setResponses([
					fauxAssistantMessage(fauxToolCall("read", { path }, { id: "r" }), { stopReason: "toolUse" }),
					fauxAssistantMessage("verified"),
				]);
				await resumed.prompt("verify");
				expect(resumed.agent.state.messages.at(-2)).toMatchObject({
					role: "toolResult",
					toolCallId: "r",
					content: [{ text: "after" }],
				});
			} finally {
				await resumed.dispose();
			}
		} finally {
			await session.dispose();
			harness.cleanup();
		}
	});

	it("ignores usage from before a checkpoint when resuming before the next model answer", async () => {
		const harness = createHarness();
		const manager = SessionManager.inMemory(harness.tempDir);
		manager.appendMessage({ role: "user", content: task, timestamp: 1 });
		const firstKept = manager.appendMessage({ role: "user", content: "current task", timestamp: 2 });
		const answer = fauxAssistantMessage("saved reply");
		manager.appendMessage({ ...answer, usage: { ...answer.usage, input: 9000, totalTokens: 9000 } });
		manager.appendCompaction("previous work", firstKept, 9000);
		const session = createCodingAgent({
			sessionManager: manager,
			agentDir: harness.tempDir,
			model: { ...harness.getModel(), contextWindow: 12000 },
			streamFn: streamSimple,
			compaction,
		});
		try {
			harness.setResponses([fauxAssistantMessage("done"), fauxAssistantMessage("unexpected second call")]);
			await session.prompt("continue");
			expect(harness.faux.state.callCount).toBe(1);
			expect(manager.getEntries().filter((e) => e.type === "compaction")).toHaveLength(1);
		} finally {
			await session.dispose();
			harness.cleanup();
		}
	});

	it("merges the previous checkpoint on the next long request and replays only the newest one", async () => {
		const harness = createHarness();
		const manager = SessionManager.inMemory(harness.tempDir);
		manager.appendMessage({ role: "user", content: task, timestamp: 1 });
		const session = createCodingAgent({
			sessionManager: manager,
			agentDir: harness.tempDir,
			model: { ...harness.getModel(), contextWindow: 12000 },
			streamFn: streamSimple,
			compaction,
		});
		try {
			harness.setResponses([
				fauxAssistantMessage("first checkpoint"),
				fauxAssistantMessage("answer one"),
				(context) => {
					const input = JSON.stringify(context.messages);
					expect(input).toContain("first checkpoint");
					expect(input).toContain("answer one");
					return fauxAssistantMessage("updated checkpoint");
				},
				fauxAssistantMessage("answer two"),
			]);
			await session.prompt("continue");
			await session.prompt(task);
			expect(manager.getEntries().filter((e) => e.type === "compaction")).toHaveLength(2);
			expect(manager.buildSessionContext().messages).toMatchObject([
				{ role: "compactionSummary", summary: "updated checkpoint" },
				{ role: "user" },
				{ role: "assistant" },
			]);
			expect(session.agent.state.messages.slice(1)).toEqual(manager.buildSessionContext().messages);
		} finally {
			await session.dispose();
			harness.cleanup();
		}
	});

	it("discards a summary when cancellation races with the response", async () => {
		const harness = createHarness();
		const manager = SessionManager.inMemory(harness.tempDir);
		manager.appendMessage({ role: "user", content: task, timestamp: 1 });
		const session = createCodingAgent({
			sessionManager: manager,
			agentDir: harness.tempDir,
			model: { ...harness.getModel(), contextWindow: 12000 },
			streamFn: streamSimple,
			compaction,
		});
		try {
			harness.setResponses([
				() => {
					session.abort();
					return fauxAssistantMessage("late summary");
				},
			]);
			await session.prompt("continue");
			expect(manager.getEntries().some((entry) => entry.type === "compaction")).toBe(false);
			expect(session.agent.state.messages.at(-1)).toMatchObject({ role: "assistant", stopReason: "aborted" });
			expect(harness.faux.state.callCount).toBe(1);
		} finally {
			await session.dispose();
			harness.cleanup();
		}
	});

	it.each(["error", "aborted", "length", "empty"] as const)(
		"preserves history when summarization returns %s",
		async (reason) => {
			const harness = createHarness();
			const manager = SessionManager.inMemory(harness.tempDir);
			manager.appendMessage({ role: "user", content: task, timestamp: 1 });
			const session = createCodingAgent({
				sessionManager: manager,
				agentDir: harness.tempDir,
				model: { ...harness.getModel(), contextWindow: 12000 },
				streamFn: streamSimple,
				compaction,
			});
			try {
				harness.setResponses([
					fauxAssistantMessage(reason === "empty" ? "" : "partial", {
						stopReason: reason === "empty" ? "stop" : reason,
					}),
				]);
				await expect(session.prompt("continue")).rejects.toThrow(/summar/i);
				expect(manager.getEntries().some((entry) => entry.type === "compaction")).toBe(false);
				expect(manager.buildSessionContext().messages[0]).toMatchObject({ content: task });
			} finally {
				await session.dispose();
				harness.cleanup();
			}
		},
	);
});
