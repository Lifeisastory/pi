import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { fauxAssistantMessage, fauxProvider, fauxThinking, fauxToolCall } from "@earendil-works/pi-ai";
import { stripTerminalSequences, type Terminal, TuiAltScreen } from "@earendil-works/pi-tui";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runLocalCli } from "../src/cli/local.ts";
import { attachFiles, originalPrompt, workingDiff } from "../src/cli/tui/files.ts";
import { SessionManager } from "../src/coding-session.ts";
import { ENV_AGENT_DIR, ENV_SESSION_DIR } from "../src/config.ts";
import { AuthStorage } from "../src/core/auth-storage.ts";
import { ModelRuntime } from "../src/core/model-runtime.ts";

class TestTerminal implements Terminal {
	columns = 100;
	rows = 36;
	kittyProtocolActive = false;
	stopped = false;
	send: (data: string) => void = () => {};
	start(input: (data: string) => void) {
		this.send = input;
	}
	stop() {
		this.stopped = true;
	}
	async drainInput() {}
	write() {}
	moveBy() {}
	hideCursor() {}
	showCursor() {}
	clearLine() {}
	clearFromCursor() {}
	clearScreen() {}
	setTitle() {}
	setProgress() {}
	setProgramStatus() {}
}

describe("terminal UI", () => {
	let cwd: string;
	let controller: AbortController;
	let run: Promise<void> | undefined;
	beforeEach(() => {
		cwd = mkdtempSync(join(tmpdir(), "pi-tui-"));
		controller = new AbortController();
		vi.stubEnv(ENV_AGENT_DIR, join(cwd, "config"));
		vi.stubEnv(ENV_SESSION_DIR, join(cwd, "sessions"));
		vi.stubEnv("PI_OFFLINE", "1");
	});
	afterEach(async () => {
		controller.abort();
		await run;
		run = undefined;
		vi.unstubAllEnvs();
		rmSync(cwd, { recursive: true, force: true });
	});

	async function launch(tokensPerSecond?: number) {
		const terminal = new TestTerminal();
		const screen = new TuiAltScreen(terminal, true);
		const faux = fauxProvider({
			provider: "local-test",
			models: [
				{ id: "first", reasoning: true },
				{ id: "second", reasoning: true },
			],
			tokenSize: { min: 1, max: 1 },
			tokensPerSecond,
		});
		const io = {
			cwd,
			signal: controller.signal,
			terminal: true,
			screen: () => screen,
			input: new PassThrough(),
			output: new PassThrough(),
			error: new PassThrough(),
		};
		run = runLocalCli(["--model", "local-test/first", "--session", "task.jsonl"], io, async () => {
			const runtime = await ModelRuntime.create({
				modelsPath: null,
				credentials: AuthStorage.inMemory(),
				refreshOnCreate: false,
			});
			runtime.registerNativeProvider(faux.provider);
			return runtime;
		});
		const lines = () => screen.getScreenLines().map(stripTerminalSequences).join("\n");
		const see = async (text: string) =>
			vi.waitFor(() => expect(lines()).toContain(text), { timeout: 2500, interval: 20 });
		const submit = (text: string) => {
			for (const ch of text) terminal.send(ch);
			terminal.send("\r");
		};
		await see("Ready");
		return { terminal, faux, lines, see, submit };
	}

	it("expands only explicit text attachments once and rejects invalid input", async () => {
		writeFileSync(join(cwd, "a b.txt"), "Hello @next");
		const text = 'a@b.com @"a b.txt" @"a b.txt"';
		const result = await attachFiles(text, cwd);
		expect(result.match(/Hello @next/g)).toHaveLength(1);
		expect(originalPrompt(result)).toBe(text);
		expect(await attachFiles("me@example.com", cwd)).toBe("me@example.com");
		await expect(attachFiles("@../outside", cwd)).rejects.toThrow("Outside");
		writeFileSync(join(cwd, "binary"), Buffer.from([0, 1]));
		await expect(attachFiles("@binary", cwd)).rejects.toThrow("UTF-8");
		writeFileSync(join(cwd, "large"), "x".repeat(131073));
		await expect(attachFiles("@large", cwd)).rejects.toThrow("128 KiB");
		await expect(workingDiff(cwd, controller.signal)).rejects.toThrow("Git");
	});

	it("runs local commands, switches models and restores history without model calls", async () => {
		const { terminal, faux, lines, see, submit } = await launch();
		submit("/help");
		await see("/compact");
		submit("/model");
		await see("local-test/second");
		terminal.send("\x1b[B");
		terminal.send("\r");
		await vi.waitFor(() => expect(lines().split("\n")[0]).toContain("local-test/second"));
		submit("/thinking high");
		await see("high");
		submit("/status");
		await see("task.jsonl");
		submit("/context");
		await see("messages");
		expect(faux.state.callCount).toBe(0);
		faux.setResponses([fauxAssistantMessage("saved response")]);
		submit("hello");
		await see("saved response");
		submit("/clear");
		await vi.waitFor(() => expect(lines()).not.toContain("saved response"));
		submit("/new");
		await see("Pi Code Agent");
		submit("/resume task.jsonl");
		await see("saved response");
		expect(lines()).toContain("high");
		expect(faux.state.callCount).toBe(1);
		submit("/exit");
		await run;
		expect(terminal.stopped).toBe(true);
	});

	it("shows streamed content, edit previews and a local Git diff panel", async () => {
		const path = join(cwd, "demo.txt");
		writeFileSync(path, "before\n");
		execFileSync("git", ["init", "--quiet"], { cwd });
		execFileSync("git", ["-c", "core.autocrlf=false", "add", "--", "demo.txt"], { cwd });
		const { terminal, faux, lines, see, submit } = await launch();
		let input = "";
		faux.setResponses([
			(context) => {
				input = JSON.stringify(context.messages.at(-1));
				return fauxAssistantMessage(
					[
						fauxThinking("inspect input"),
						fauxToolCall("edit", { path: "demo.txt", edits: [{ oldText: "before", newText: "after" }] }),
					],
					{ stopReason: "toolUse" },
				);
			},
			fauxAssistantMessage("**finished**"),
		]);
		submit("edit @demo.txt please");
		await see("finished");
		expect(input).toContain("before");
		expect(readFileSync(path, "utf8").trim()).toBe("after");
		expect(lines()).toContain("inspect input");
		expect(lines()).toContain("edit  demo.txt");
		expect(lines()).toContain("after");
		expect(lines().match(/finished/g)).toHaveLength(1);
		expect(lines()).not.toContain("attached-files");
		writeFileSync(join(cwd, "other.txt"), "untracked");
		expect(await workingDiff(cwd, controller.signal)).toContain("+ untracked  other.txt");
		submit("/diff demo.txt");
		await see("Git diff");
		expect(lines()).toContain("+after");
		expect(lines()).not.toContain("other.txt");
		terminal.send("\x1b");
		await see("finished");
		submit("/usage");
		await see("tokens");
		expect(faux.state.callCount).toBe(2);
	});

	it("completes file names, preserves multiline text and keeps a failed attachment editable", async () => {
		writeFileSync(join(cwd, "notes example.txt"), "included text");
		const { terminal, faux, lines, see, submit } = await launch();
		submit("check @missing.txt please");
		await see("ENOENT");
		expect(lines()).toContain("check @missing.txt please");
		expect(faux.state.callCount).toBe(0);
		terminal.send("\x03");
		for (const ch of "check @note") terminal.send(ch);
		await see("notes example.txt");
		terminal.send("\t");
		await see('@"notes example.txt"');
		terminal.send("\n");
		let input = "";
		faux.setResponses([
			(context) => {
				input = JSON.stringify(context.messages.at(-1));
				return fauxAssistantMessage("checked");
			},
		]);
		submit("second line");
		await see("checked");
		expect(input).toContain("included text");
		expect(input).toContain("\\nsecond line");
	});

	it("interrupts an in-flight stream and accepts another prompt", async () => {
		const { terminal, faux, see, submit } = await launch(50);
		faux.setResponses([fauxAssistantMessage(`partial ${"a".repeat(300)}`), fauxAssistantMessage("next reply")]);
		submit("go");
		await see("partial");
		terminal.send("\x03");
		await see("已中断");
		submit("next");
		await see("next reply");
	});

	it("manually compacts a short session and records the summary", async () => {
		const { faux, see, submit } = await launch();
		faux.setResponses([
			fauxAssistantMessage("first reply"),
			fauxAssistantMessage("second reply"),
			fauxAssistantMessage("summary"),
			fauxAssistantMessage("summary"),
		]);
		submit("one");
		await see("first reply");
		submit("two");
		await see("second reply");
		submit("/compact");
		await see("已压缩");
		expect(
			SessionManager.open(join(cwd, "task.jsonl"))
				.getEntries()
				.some((e) => e.type === "compaction"),
		).toBe(true);
	});
});
