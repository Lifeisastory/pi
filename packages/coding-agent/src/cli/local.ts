import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { parseArgs } from "node:util";
import { type CodingSession, createCodingAgent, SessionManager } from "../coding-session.ts";
import { ENV_SESSION_DIR, getAgentDir } from "../config.ts";
import { findInitialModel, resolveCliModel } from "../core/model-resolver.ts";
import { ModelRuntime } from "../core/model-runtime.ts";
import { SettingsManager } from "../core/settings-manager.ts";
import { pathsEqual, resolvePath } from "../utils/paths.ts";
import { isValidThinkingLevel } from "./args.ts";

const help = `Usage: pi-local [options] [prompt]

  -p, --print                 Run one prompt and exit
  -m, --model provider/id     Select a model configured in pi
  -c, --continue              Continue the latest session in this directory
      --session file.jsonl    Open or create a session file
      --no-session            Keep the conversation in memory
      --shell bash|powershell Override the platform shell
  -h, --help                  Show this help

Without a prompt, enter one instruction per line. During a turn, type to steer or press Ctrl+C to interrupt.
Use /exit to leave. Tools can edit files and execute local commands.
`;

interface CliIO {
	input: Readable;
	output: Writable;
	error: Writable;
	terminal: boolean;
	signal: AbortSignal;
	cwd: string;
}

function display(session: CodingSession, io: CliIO): () => void {
	let streamed = false;
	return session.agent.subscribe((event) => {
		if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") {
			io.output.write(event.assistantMessageEvent.delta);
			streamed = true;
		} else if (event.type === "message_end" && event.message.role === "assistant") {
			const text = event.message.content
				.filter((block) => block.type === "text")
				.map((block) => block.text)
				.join("");
			if (!streamed && text) io.output.write(text);
			if ((streamed || text) && !text.endsWith("\n")) io.output.write("\n");
			streamed = false;
		} else if (event.type === "tool_execution_start") {
			io.error.write(`[tool] ${event.toolName}\n`);
		} else if (event.type === "tool_execution_end" && event.isError) {
			io.error.write(`[failed] ${event.toolName}\n`);
		}
	});
}

async function interactive(session: CodingSession, io: CliIO): Promise<void> {
	const lines = createInterface({
		input: io.input,
		output: io.error,
		terminal: io.terminal,
		prompt: "> ",
		crlfDelay: Infinity,
	});
	const stop = () => lines.close();
	io.signal.addEventListener("abort", stop, { once: true });
	lines.on("SIGINT", () => {
		if (session.agent.state.isStreaming) session.abort();
		else lines.close();
	});
	let active: Promise<void> | undefined;
	let closed = false;
	lines.on("close", () => {
		closed = true;
	});
	const showPrompt = () => {
		if (io.terminal && !closed) lines.prompt();
	};
	try {
		showPrompt();
		for await (const line of lines) {
			if (io.signal.aborted || line.trim() === "/exit") break;
			if (!line.trim()) {
				showPrompt();
				continue;
			}
			if (session.agent.state.isStreaming) {
				session.steer(line);
				continue;
			}
			active = session
				.prompt(line)
				.catch((error) => {
					if (!io.signal.aborted) io.error.write(`${error instanceof Error ? error.message : String(error)}\n`);
				})
				.finally(showPrompt);
			// A pipe is a sequence of complete turns. A terminal can supply steering during a run.
			if (!io.terminal) await active;
		}
	} finally {
		io.signal.removeEventListener("abort", stop);
		lines.close();
		if (session.agent.state.isStreaming) session.abort();
		await active;
	}
}

export async function runLocalCli(args: string[], io: CliIO, createRuntime = ModelRuntime.create): Promise<void> {
	const { values, positionals } = parseArgs({
		args,
		allowPositionals: true,
		options: {
			help: { type: "boolean", short: "h" },
			print: { type: "boolean", short: "p" },
			model: { type: "string", short: "m" },
			continue: { type: "boolean", short: "c" },
			session: { type: "string" },
			"no-session": { type: "boolean" },
			shell: { type: "string" },
		},
	});
	if (values.help) {
		io.output.write(help);
		return;
	}
	const prompt = positionals.join(" ").trim();
	if (values.print && !prompt) throw new Error("Provide a prompt with --print");
	if ([values.continue, values.session, values["no-session"]].filter(Boolean).length > 1) {
		throw new Error("Choose only one of --continue, --session and --no-session");
	}
	const shell = values.shell;
	if (shell !== undefined && shell !== "bash" && shell !== "powershell") throw new Error("Invalid --shell");
	const { cwd, signal } = io;
	signal.throwIfAborted();
	const dir = process.env[ENV_SESSION_DIR] || undefined;
	let manager: SessionManager;
	if (values["no-session"]) manager = SessionManager.inMemory(cwd);
	else if (values.continue) manager = SessionManager.continueRecent(cwd, dir);
	else if (values.session) {
		manager = SessionManager.open(resolvePath(values.session, cwd), dir, cwd);
		const savedCwd = manager.getHeader()?.cwd;
		if (savedCwd && !pathsEqual(savedCwd, cwd)) throw new Error(`Resume this session from ${savedCwd}`);
	} else manager = SessionManager.create(cwd, dir);

	const settings = SettingsManager.create(cwd, getAgentDir(), { projectTrusted: false });
	const runtime = await createRuntime({ signal, allowModelNetwork: false });
	try {
		signal.throwIfAborted();
		const previous = manager.buildSessionContext();
		const saved = previous.model;
		const selected = values.model ? resolveCliModel({ cliModel: values.model, modelRuntime: runtime }) : undefined;
		if (selected?.error) throw new Error(selected.error);
		if (selected?.warning) io.error.write(`${selected.warning}\n`);
		let model = selected?.model;
		if (!model && saved) {
			model = runtime.getModel(saved.provider, saved.modelId);
			if (!model) throw new Error(`Cannot restore ${saved.provider}/${saved.modelId}. Specify --model to switch.`);
		}
		if (!model) {
			const initial = await findInitialModel({
				scopedModels: [],
				isContinuing: false,
				modelRuntime: runtime,
				defaultProvider: settings.getDefaultProvider(),
				defaultModelId: settings.getDefaultModel(),
			});
			model = initial.model;
		}
		if (!model)
			throw new Error(
				runtime.getError() || "No configured model. Configure pi credentials or select --model provider/id.",
			);
		const thinkingLevel =
			selected?.thinkingLevel ??
			(saved && isValidThinkingLevel(previous.thinkingLevel) ? previous.thinkingLevel : undefined) ??
			settings.getModelThinkingLevel(model.provider, model.id) ??
			settings.getDefaultThinkingLevel();
		const retry = settings.getProviderRetrySettings();
		const session = createCodingAgent({
			model,
			sessionManager: manager,
			thinkingLevel,
			shell,
			streamFn: (model, context, options) => runtime.streamSimple(model, context, { ...retry, ...options }),
			tools: {
				bash: { shellPath: settings.getShellPath(), commandPrefix: settings.getShellCommandPrefix() },
				read: { autoResizeImages: settings.getImageAutoResize() },
			},
			blockImages: settings.getBlockImages(),
			loop: { transport: settings.getTransport(), maxRetryDelayMs: retry.maxRetryDelayMs },
		});
		const unsubscribe = display(session, io);
		const abort = () => session.abort();
		signal.addEventListener("abort", abort, { once: true });
		try {
			signal.throwIfAborted();
			if (prompt) await session.prompt(prompt);
			else await interactive(session, io);
		} finally {
			signal.removeEventListener("abort", abort);
			unsubscribe();
			await session.dispose();
		}
	} finally {
		await runtime.dispose();
	}
}
