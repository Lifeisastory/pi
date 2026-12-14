import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agent } from "@earendil-works/pi-agent-core";
import { fauxAssistantMessage, fauxToolCall, registerFauxProvider, streamSimple } from "@earendil-works/pi-ai/compat";
import { describe, expect, it } from "vitest";
import { createAllTools, createLocalTools } from "../src/tools.ts";

describe("standalone coding tools", () => {
	it("keeps prompt metadata without attaching presentation callbacks", () => {
		const tools = createAllTools(process.cwd());
		expect(Object.keys(tools).sort()).toEqual(["bash", "edit", "find", "grep", "ls", "powershell", "read", "write"]);
		for (const tool of Object.values(tools)) {
			expect(tool).toHaveProperty("promptSnippet", expect.any(String));
			expect(tool).not.toHaveProperty("renderCall");
			expect(tool).not.toHaveProperty("renderResult");
			expect(tool).not.toHaveProperty("renderShell");
		}
	});

	it("selects one platform shell by default and allows an explicit override", () => {
		const names = createLocalTools(process.cwd()).map((tool) => tool.name);
		expect(names).toEqual([
			"read",
			process.platform === "win32" ? "powershell" : "bash",
			"edit",
			"write",
			"grep",
			"find",
			"ls",
		]);
		for (const shell of ["bash", "powershell"] as const) {
			const tools = createLocalTools(process.cwd(), {}, shell);
			expect(tools.map((tool) => tool.name).filter((name) => name === "bash" || name === "powershell")).toEqual([
				shell,
			]);
		}
	});

	it("runs write, edit and read in the agent loop without an extension session", async () => {
		const cwd = await mkdtemp(join(tmpdir(), "pi-standalone-tools-"));
		const faux = registerFauxProvider();
		try {
			const path = "src/example.txt";
			faux.setResponses([
				fauxAssistantMessage(fauxToolCall("write", { path, content: "before" }), { stopReason: "toolUse" }),
				fauxAssistantMessage(fauxToolCall("edit", { path, edits: [{ oldText: "before", newText: "after" }] }), {
					stopReason: "toolUse",
				}),
				fauxAssistantMessage(fauxToolCall("read", { path }), { stopReason: "toolUse" }),
				fauxAssistantMessage("done"),
			]);
			const agent = new Agent({
				streamFn: streamSimple,
				initialState: { model: faux.getModel(), tools: createLocalTools(cwd) },
			});
			const completed: string[] = [];
			agent.subscribe((event) => {
				if (event.type === "tool_execution_end" && !event.isError) completed.push(event.toolName);
			});
			await agent.prompt("Create, edit and verify the example.");
			expect(completed).toEqual(["write", "edit", "read"]);
			expect(await readFile(join(cwd, path), "utf8")).toBe("after");
			expect(agent.state.messages.at(-2)).toMatchObject({
				role: "toolResult",
				toolName: "read",
				content: [{ type: "text", text: "after" }],
			});
			expect(agent.state.messages.at(-1)).toMatchObject({
				role: "assistant",
				content: [{ type: "text", text: "done" }],
			});
		} finally {
			faux.unregister();
			await rm(cwd, { recursive: true, force: true });
		}
	});
});
