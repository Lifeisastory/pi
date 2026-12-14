/** 组装本地运行环境。单次请求、逐行输入和全屏终端共用模型选择、会话恢复及工具配置。 */

import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { parseArgs } from "node:util";
import type { TuiAltScreen } from "@earendil-works/pi-tui";
import { type CodingAgentOptions, type CodingSession, createCodingAgent, SessionManager } from "../coding-session.ts";
import { ENV_SESSION_DIR, VERSION } from "../config.ts";
import { applyHttpProxySettings, configureHttpDispatcher, parseHttpIdleTimeoutMs } from "../core/http-dispatcher.ts";
import { findInitialModel, resolveCliModel } from "../core/model-resolver.ts";
import { ModelRuntime } from "../core/model-runtime.ts";
import { loadSettings } from "../core/settings-manager.ts";
import { normalizePath, pathsEqual, resolvePath } from "../utils/paths.ts";
import { isValidThinkingLevel } from "./args.ts";
import { runTui } from "./tui/index.ts";

const help = `Usage: pi [options] [prompt]
       pi auth --help

  -v, --version               Show the installed version
      --list-models           List configured models
      --provider name         Select the provider for --model

  -p, --print                 Run one prompt and exit
  -m, --model provider/id     Select a model configured in pi
  -c, --continue              Continue the latest session in this directory
      --session file.jsonl    Open or create a session file
      --no-session            Keep the conversation in memory
      --shell bash|powershell Override the platform shell
      --plain                 Use line-oriented input instead of the terminal UI
  -h, --help                  Show this help

In a terminal, use /help for commands and @file to attach text. Shift+Enter or Ctrl+J adds a line.
During a turn, type to steer or press Ctrl+C to interrupt. Use /exit to leave. Tools can edit files and execute local commands.
`;

interface CliIO {
	input: Readable;
	output: Writable;
	error: Writable;
	terminal: boolean;
	screen?: () => TuiAltScreen;
	signal: AbortSignal;
	cwd: string;
}

/** 标准输出只接收回复正文。若流中已输出增量，消息结束时不再重复打印全文。 */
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

/** 逐行处理输入。终端允许在执行中补充指令，管道输入则按顺序执行完整请求。 */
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
			// 管道中的每一行都要等上一轮完成。终端输入则可以在执行期间补充指令。
			if (!io.terminal) await active;
		}
	} finally {
		io.signal.removeEventListener("abort", stop);
		lines.close();
		if (session.agent.state.isStreaming) session.abort();
		await active;
	}
}

/** 先处理无需模型的参数，再创建运行时。会话和模型运行时按创建的逆序释放。 */
export async function runLocalCli(args: string[], io: CliIO, createRuntime = ModelRuntime.create): Promise<void> {
	const { values, positionals } = parseArgs({
		args,
		allowPositionals: true,
		options: {
			version: { type: "boolean", short: "v" },
			"list-models": { type: "boolean" },
			provider: { type: "string" },
			help: { type: "boolean", short: "h" },
			print: { type: "boolean", short: "p" },
			plain: { type: "boolean" },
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
	if (values.version) {
		io.output.write(`${VERSION}\n`);
		return;
	}
	if (values.provider && !values.model && !values["list-models"])
		throw new Error("Use --provider with --model or --list-models");
	const prompt = positionals.join(" ").trim();
	if (values.print && !prompt) throw new Error("Provide a prompt with --print");
	if ([values.continue, values.session, values["no-session"]].filter(Boolean).length > 1) {
		throw new Error("Choose only one of --continue, --session and --no-session");
	}
	const shell = values.shell;
	if (shell !== undefined && shell !== "bash" && shell !== "powershell") throw new Error("Invalid --shell");
	const { cwd, signal } = io;
	signal.throwIfAborted();
	const settings = loadSettings();
	applyHttpProxySettings(settings.httpProxy);
	configureHttpDispatcher(parseHttpIdleTimeoutMs(settings.httpIdleTimeoutMs));
	const runtime = await createRuntime({ signal });
	try {
		signal.throwIfAborted();
		if (values["list-models"]) {
			for (const model of await runtime.getAvailable(values.provider, { signal })) {
				io.output.write(`${model.provider}/${model.id}\n`);
			}
			return;
		}
		const dir = process.env[ENV_SESSION_DIR] || undefined;
		let manager: SessionManager;
		if (values["no-session"]) manager = SessionManager.inMemory(cwd);
		else if (values.continue) manager = SessionManager.continueRecent(cwd, dir);
		else if (values.session) {
			manager = SessionManager.open(resolvePath(values.session, cwd), dir, cwd);
			const savedCwd = manager.getHeader()?.cwd;
			if (savedCwd && !pathsEqual(savedCwd, cwd)) throw new Error(`Resume this session from ${savedCwd}`);
		} else manager = SessionManager.create(cwd, dir);

		// 选择顺序为命令行指定的模型、会话保存的模型、默认模型。恢复失败时提示用户显式切换。
		const previous = manager.buildSessionContext();
		const saved = previous.model;
		const selected = values.model
			? resolveCliModel({ cliProvider: values.provider, cliModel: values.model, modelRuntime: runtime })
			: undefined;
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
				defaultProvider: settings.defaultProvider,
				defaultModelId: settings.defaultModel,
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
			settings.modelThinkingLevels?.[`${model.provider}/${model.id}`] ??
			settings.defaultThinkingLevel;
		const retry = {
			timeoutMs: settings.retry?.provider?.timeoutMs,
			maxRetries: settings.retry?.provider?.maxRetries,
			maxRetryDelayMs: settings.retry?.provider?.maxRetryDelayMs ?? 60000,
		};
		const options: CodingAgentOptions = {
			model,
			sessionManager: manager,
			customPrompt: settings.customPrompt,
			compaction: settings.compaction,
			thinkingLevel,
			shell,
			streamFn: (model, context, options) => runtime.streamSimple(model, context, { ...retry, ...options }),
			tools: {
				bash: {
					shellPath: settings.shellPath ? normalizePath(settings.shellPath) : undefined,
					commandPrefix: settings.shellCommandPrefix,
				},
				read: { autoResizeImages: settings.images?.autoResize ?? true },
			},
			blockImages: settings.images?.blockImages ?? false,
			loop: { transport: settings.transport ?? "auto", maxRetryDelayMs: retry.maxRetryDelayMs },
		};
		if (io.screen && io.terminal && !prompt && !values.plain) {
			await runTui(io.screen(), signal, runtime, { ...options, sessionManager: manager }, dir);
			return;
		}
		const session = createCodingAgent(options);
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
