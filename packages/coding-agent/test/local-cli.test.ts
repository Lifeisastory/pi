import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runLocalCli } from "../src/cli/local.ts";
import { SessionManager } from "../src/coding-session.ts";
import { ENV_AGENT_DIR, ENV_SESSION_DIR, VERSION } from "../src/config.ts";
import { AuthStorage } from "../src/core/auth-storage.ts";
import { ModelRuntime } from "../src/core/model-runtime.ts";

describe("local CLI", () => {
	let cwd: string;
	beforeEach(() => {
		cwd = mkdtempSync(join(tmpdir(), "pi-local-cli-"));
		vi.stubEnv(ENV_AGENT_DIR, join(cwd, "config"));
		vi.stubEnv(ENV_SESSION_DIR, join(cwd, "sessions"));
		vi.stubEnv("PI_OFFLINE", "1");
	});
	afterEach(() => {
		vi.unstubAllEnvs();
		rmSync(cwd, { recursive: true, force: true });
	});

	function setup(input: string | PassThrough = "") {
		const faux = fauxProvider({ provider: "local-test", tokenSize: { min: 1, max: 1 } });
		const modelArgs = ["--model", `${faux.getModel().provider}/${faux.getModel().id}`];
		const createRuntime = async () => {
			const runtime = await ModelRuntime.create({
				modelsPath: null,
				credentials: AuthStorage.inMemory(),
				refreshOnCreate: false,
			});
			runtime.registerNativeProvider(faux.provider);
			return runtime;
		};
		const output = new PassThrough();
		const error = new PassThrough();
		const chunks: string[] = [];
		output.on("data", (chunk) => chunks.push(chunk.toString()));
		const controller = new AbortController();
		const io = {
			cwd,
			output,
			error,
			input: typeof input === "string" ? Readable.from([input]) : input,
			terminal: typeof input !== "string",
			screen: () => {
				throw new Error("Unexpected terminal UI");
			},
			signal: controller.signal,
		};
		return {
			faux,
			modelArgs,
			chunks,
			error,
			controller,
			run: (args: string[]) => runLocalCli(args, io, createRuntime),
		};
	}

	it("honors the custom prompt and disabled compaction while keeping project instructions", async () => {
		const config = join(cwd, "config");
		mkdirSync(config, { recursive: true });
		writeFileSync(
			join(config, "settings.json"),
			JSON.stringify({ customPrompt: "Work on TypeScript.", compaction: { enabled: false } }),
		);
		writeFileSync(join(cwd, "AGENTS.md"), "Keep all tests local.");
		const cli = setup();
		const manager = SessionManager.open(join(cwd, "large.jsonl"), undefined, cwd);
		manager.appendMessage({ role: "user", content: "x".repeat(480000), timestamp: 1 });
		cli.faux.setResponses([
			(context) => {
				const system = JSON.stringify(context.messages[0]);
				expect(system).toContain("Work on TypeScript.");
				expect(system).toContain("Keep all tests local.");
				expect(context.messages[1]).toMatchObject({ role: "user", content: "x".repeat(480000) });
				return fauxAssistantMessage("OK");
			},
		]);
		await cli.run([...cli.modelArgs, "--session", "large.jsonl", "-p", "continue"]);
		expect(cli.faux.state.callCount).toBe(1);
		expect(existsSync(join(config, "models-store.json"))).toBe(false);
	});
	it("streams text once, routes tool progress to stderr and reopens the same session", async () => {
		const first = setup();
		first.faux.setResponses([
			fauxAssistantMessage(fauxToolCall("write", { path: "sample.txt", content: "value" }), {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage("complete"),
		]);
		const session = ["--session", "task.jsonl"];
		await first.run([...first.modelArgs, ...session, "-p", "write"]);
		expect(first.chunks.join("")).toEqual("complete\n");
		expect(first.chunks.length).toBeGreaterThan(2);
		expect(first.error.read().toString()).toContain("[tool] write");
		expect(existsSync(join(cwd, "sample.txt"))).toBe(true);
		const second = setup();
		second.faux.setResponses([fauxAssistantMessage("continued")]);
		await second.run([...session, "-p", "next"]);
		expect(second.chunks.join("")).toBe("continued\n");
		expect(
			SessionManager.open(join(cwd, "task.jsonl"))
				.buildSessionContext()
				.messages.map((m) => m.role),
		).toEqual(["user", "assistant", "toolResult", "assistant", "user", "assistant"]);
	});

	it("runs readline turns in order, stops on /exit and leaves no session in memory-only mode", async () => {
		const cli = setup("first\nsecond\n/exit\nignored\n");
		cli.faux.setResponses([fauxAssistantMessage("one"), fauxAssistantMessage("two")]);
		await cli.run([...cli.modelArgs, "--no-session"]);
		expect(cli.chunks.join("")).toBe("one\ntwo\n");
		expect(existsSync(join(cwd, "sessions"))).toBe(false);
	});

	it("continues the latest session in the working directory", async () => {
		const first = setup();
		first.faux.setResponses([fauxAssistantMessage("saved")]);
		await first.run([...first.modelArgs, "-p", "first"]);
		const second = setup();
		second.faux.setResponses([fauxAssistantMessage("restored")]);
		await second.run(["--continue", "-p", "second"]);
		const history = SessionManager.continueRecent(cwd, join(cwd, "sessions")).buildSessionContext();
		expect(history.messages.map((message) => message.role)).toEqual(["user", "assistant", "user", "assistant"]);
		expect(second.chunks.join("")).toBe("restored\n");
	});

	it("steers an active terminal turn and closes readline on cancellation", async () => {
		const input = new PassThrough();
		const cli = setup(input);
		const seen: string[] = [];
		cli.faux.setResponses([
			async () => {
				input.write("also verify\r");
				await new Promise<void>((resolve) => setImmediate(resolve));
				return fauxAssistantMessage("first");
			},
			(context) => {
				for (const message of context.messages) {
					if (message.role !== "user" || !Array.isArray(message.content)) continue;
					for (const block of message.content) if (block.type === "text") seen.push(block.text);
				}
				return fauxAssistantMessage("verified");
			},
		]);
		const run = cli.run([...cli.modelArgs, "--plain", "--no-session"]);
		try {
			input.write("begin\r");
			await vi.waitFor(() => expect(cli.chunks.join("")).toContain("verified"), { timeout: 5000 });
			expect(seen).toEqual(["begin", "also verify"]);
		} finally {
			cli.controller.abort();
			await run;
			input.destroy();
		}
	});

	it("fails a one-shot request on model error", async () => {
		const cli = setup();
		cli.faux.setResponses([fauxAssistantMessage("", { stopReason: "error", errorMessage: "offline failure" })]);
		await expect(cli.run([...cli.modelArgs, "--no-session", "-p", "fail"])).rejects.toThrow("offline failure");
	});

	it("prints the version and filters the local model list without creating a session", async () => {
		const cli = setup();
		await cli.run(["--version"]);
		expect(cli.chunks.join("")).toBe(`${VERSION}\n`);
		cli.chunks.length = 0;
		await cli.run(["--list-models", "--provider", "local-test"]);
		expect(cli.chunks.join("")).toContain(cli.modelArgs[1]);
		expect(existsSync(join(cwd, "sessions"))).toBe(false);
		expect(cli.faux.state.callCount).toBe(0);
	});
	it("validates incompatible options and supports help before loading a model", async () => {
		const cli = setup();
		await expect(cli.run(["--no-session", "-c"])).rejects.toThrow("Choose only one");
		await expect(cli.run(["--shell", "unknown"])).rejects.toThrow("Invalid");
		await expect(cli.run(["-p"])).rejects.toThrow("prompt");
		await cli.run(["--help"]);
		expect(cli.chunks.join("")).toContain("--continue");
	});
});
