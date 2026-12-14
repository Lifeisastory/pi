import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { fauxAssistantMessage, fauxToolCall, registerSessionResourceCleanup } from "@earendil-works/pi-ai";
import { streamSimple } from "@earendil-works/pi-ai/compat";
import { describe, expect, it } from "vitest";
import { createCodingAgent, SessionManager } from "../../src/coding-session.ts";
import { createHarness } from "./harness.ts";

function transcript(messages: readonly AgentMessage[]) {
	return messages
		.filter((message) => message.role !== "system")
		.map((message) => {
			if (message.role === "toolResult") {
				return {
					role: message.role,
					name: message.toolName,
					id: message.toolCallId,
					content: message.content,
					error: message.isError,
					details: message.details,
				};
			}
			if (message.role === "assistant" || message.role === "user")
				return { role: message.role, content: message.content };
			throw new Error(`Unexpected message: ${message.role}`);
		});
}

describe("CodingSession", () => {
	it("persists a write, edit, read and reply, then resumes with fresh project instructions", async () => {
		const harness = createHarness();
		const cwd = harness.tempDir;
		const sessionManager = SessionManager.create(cwd, join(cwd, "sessions"));
		const options = { model: harness.getModel(), streamFn: streamSimple, agentDir: join(cwd, "config") };
		const path = "sample.txt";
		const task = "Create and check sample.txt";
		const responses = () => [
			fauxAssistantMessage(fauxToolCall("write", { path, content: "before" }, { id: "w" }), {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage(
				fauxToolCall("edit", { path, edits: [{ oldText: "before", newText: "after" }] }, { id: "e" }),
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage(fauxToolCall("read", { path }, { id: "r" }), { stopReason: "toolUse" }),
			fauxAssistantMessage("verified"),
		];
		try {
			let history: ReturnType<typeof transcript>;
			writeFileSync(join(cwd, "AGENTS.md"), "Keep tests local.");
			const session = createCodingAgent({ ...options, sessionManager });
			try {
				expect(session.agent.state.systemPrompt).toContain("Keep tests local.");
				harness.setResponses(responses());
				await session.prompt(task);
				history = transcript(session.agent.state.messages);
				expect(history).toMatchObject([
					{ role: "user" },
					{ role: "assistant", content: [{ type: "toolCall", name: "write", id: "w" }] },
					{ role: "toolResult", name: "write", id: "w", error: false },
					{ role: "assistant", content: [{ type: "toolCall", name: "edit", id: "e" }] },
					{ role: "toolResult", name: "edit", id: "e", error: false },
					{ role: "assistant", content: [{ type: "toolCall", name: "read", id: "r" }] },
					{ role: "toolResult", name: "read", id: "r", content: [{ type: "text", text: "after" }], error: false },
					{ role: "assistant", content: [{ type: "text", text: "verified" }] },
				]);
				expect(readFileSync(join(cwd, path), "utf8")).toBe("after");
			} finally {
				await session.dispose();
			}

			writeFileSync(join(cwd, "AGENTS.md"), "Use the new project rules.");
			const resumed = createCodingAgent({
				...options,
				sessionManager: SessionManager.continueRecent(cwd, join(cwd, "sessions")),
			});
			try {
				expect(resumed.agent.state.systemPrompt).toContain("Use the new project rules.");
				expect(resumed.agent.state.messages.filter((message) => message.role === "system")).toHaveLength(1);
				expect(transcript(resumed.agent.state.messages)).toEqual(history);
				harness.setResponses([fauxAssistantMessage("continued")]);
				await resumed.prompt("continue");
				expect(resumed.sessionManager.buildSessionContext().messages).toHaveLength(10);
			} finally {
				await resumed.dispose();
			}
		} finally {
			harness.cleanup();
		}
	});

	it("aborts a running tool and waits for settlement before disposing resources once", async () => {
		const harness = createHarness();
		const sessionManager = SessionManager.inMemory(harness.tempDir);
		const cleaned: string[] = [];
		const unregister = registerSessionResourceCleanup((id) => {
			if (id === sessionManager.getSessionId()) cleaned.push(id);
		});
		let started!: () => void;
		const running = new Promise<void>((resolve) => {
			started = resolve;
		});
		const session = createCodingAgent({
			sessionManager,
			model: harness.getModel(),
			streamFn: streamSimple,
			shell: "bash",
			agentDir: harness.tempDir,
			tools: {
				bash: {
					operations: {
						exec: async (_cmd, cwd, options) => {
							expect(cwd).toBe(harness.tempDir);
							expect(options.env?.PI_SESSION_ID).toBe(sessionManager.getSessionId());
							started();
							return new Promise((_resolve, reject) =>
								options.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true }),
							);
						},
					},
				},
			},
		});
		try {
			harness.setResponses([
				fauxAssistantMessage(fauxToolCall("bash", { command: "wait" }), { stopReason: "toolUse" }),
			]);
			const task = session.prompt("start");
			await running;
			await Promise.all([session.dispose(), session.dispose(), task]);
			expect(session.agent.state.isStreaming).toBe(false);
			expect(harness.faux.state.callCount).toBe(1);
			expect(session.agent.state.messages.at(-1)).toMatchObject({ role: "assistant", stopReason: "aborted" });
			expect(cleaned).toEqual([sessionManager.getSessionId()]);
			await expect(session.prompt("closed")).rejects.toThrow("closed");
		} finally {
			await session.dispose();
			unregister();
			harness.cleanup();
		}
	});
});
