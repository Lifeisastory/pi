/** 全屏终端控制器。管理输入、命令和视图切换，通过会话订阅智能体事件。 */

import { existsSync } from "node:fs";
import { basename, resolve } from "node:path";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import {
	Container,
	Editor,
	getKeybindings,
	isKeyRelease,
	ScrollView,
	type SelectItem,
	SelectList,
	Text,
	type TuiAltScreen,
	VStack,
} from "@earendil-works/pi-tui";
import chalk from "chalk";
import {
	type CodingAgentOptions,
	compactSessionContext,
	createCodingAgent,
	SessionManager,
} from "../../coding-session.ts";
import { estimateContextTokens } from "../../core/compaction/engine.ts";
import type { ModelRuntime } from "../../core/model-runtime.ts";
import { addUsageToTotals, createUsageTotals, getUsageCostBreakdown } from "../../core/usage-totals.ts";
import { pathsEqual, shortenHomePath } from "../../utils/paths.ts";
import { isValidThinkingLevel } from "../args.ts";
import { attachFiles, branchName, completions, workingDiff } from "./files.ts";
import { accent, bar, clean, colorDiff, menuTheme, muted, Transcript } from "./view.ts";

const commands = [
	{ name: "help", description: "快捷键与命令" },
	{ name: "model", description: "选择模型", argumentHint: "[provider/id]" },
	{ name: "thinking", description: "切换思考级别", argumentHint: "[level]" },
	{ name: "new", description: "新建会话" },
	{ name: "resume", description: "恢复当前目录的会话", argumentHint: "[file.jsonl]" },
	{ name: "clear", description: "清屏，保留上下文" },
	{ name: "compact", description: "请求当前模型压缩历史，消耗 token" },
	{ name: "context", description: "查看上下文窗口" },
	{ name: "usage", description: "查看会话用量与费用" },
	{ name: "diff", description: "查看本地 Git 差异", argumentHint: "[path]" },
	{ name: "status", description: "查看当前配置与会话路径" },
	{ name: "exit", description: "退出" },
];

type Options = CodingAgentOptions & { sessionManager: SessionManager };

/** 按活动消息估算当前窗口占用，按全部已保存记录累计用量，避免压缩后漏算历史费用。 */
function metrics(options: Options, messages: Parameters<typeof estimateContextTokens>[0]) {
	const entries = options.sessionManager.getEntries();
	const { tokens } = estimateContextTokens(messages, entries);
	const window = options.model.contextWindow;
	const percent = window > 0 ? `${((100 * tokens) / window).toFixed(1)}%` : "—";
	const totals = createUsageTotals();
	for (const entry of entries) {
		if (entry.type === "message") {
			const message = entry.message;
			if ((message.role === "assistant" || message.role === "toolResult") && message.usage)
				addUsageToTotals(totals, message.usage);
		} else if ((entry.type === "usage" || entry.type === "compaction") && entry.usage)
			addUsageToTotals(totals, entry.usage);
	}
	const usage = `In ${totals.input}  Out ${totals.output}  Cache ${totals.cacheRead + totals.cacheWrite}  $${totals.cost.toFixed(4)}`;
	return { usage, percent, context: `Context ~${tokens} / ${window} tokens (${percent})` };
}

/** 接管终端直到退出。运行时由调用方管理，本函数负责释放会话、订阅和终端状态。 */
export async function runTui(
	ui: TuiAltScreen,
	signal: AbortSignal,
	runtime: ModelRuntime,
	initial: Options,
	dir?: string,
): Promise<void> {
	const cwd = initial.sessionManager.getCwd();
	const editor = new Editor(
		ui,
		{ borderColor: accent, selectList: menuTheme },
		{ paddingX: 1, autocompleteMaxVisible: 6 },
	);
	editor.setAutocompleteProvider(completions(commands, cwd));
	const transcript = new Transcript();
	const scroll = new ScrollView(transcript, { primary: true, follow: "end", scrollbar: "auto" });
	const controls = new Container();
	controls.addChild(editor);
	let options = initial;
	let session = createCodingAgent(options);
	let stats = metrics(options, session.agent.state.messages);
	let branch = "";
	let readingBranch: Promise<void> | undefined;
	let menu: SelectList | undefined;
	let showingDiff = false;
	let activity = "";
	let operation: AbortController | undefined;
	let running: Promise<void> | undefined;
	let closed = false;
	let finish: () => void = () => {};
	const done = new Promise<void>((resolve) => {
		finish = resolve;
	});
	const header = bar(
		() =>
			accent.bold("pi  ·  ") +
			chalk.bold(clean(basename(cwd) || cwd)) +
			(branch ? muted(`  ${clean(branch)}`) : "") +
			"   " +
			clean(`${options.model.provider}/${options.model.id}`) +
			muted(`  ${session.agent.state.thinkingLevel}`),
	);
	const footer = bar(
		() =>
			(activity ? chalk.yellow(`${activity}  Ctrl+C`) : accent("Ready")) +
			muted(`  ·  Context ${stats.percent}  ·  ${stats.usage}`),
	);
	const layout = new VStack([header, { component: scroll, basis: 0, grow: 1 }, controls, footer]);

	function refresh() {
		stats = metrics(options, session.agent.state.messages);
		ui.requestRender();
	}

	function refreshBranch() {
		if (closed || readingBranch) return;
		readingBranch = branchName(cwd).then((value) => {
			readingBranch = undefined;
			branch = value;
			if (!closed) ui.requestRender();
		});
	}

	function showHistory() {
		const messages = session.agent.state.messages;
		transcript.restore(messages);
		if (!messages.some((m) => m.role === "user")) {
			transcript.note(`\n${accent.bold("Pi Code Agent")}  ${muted(clean(shortenHomePath(cwd)))}`);
			transcript.note(`输入任务开始工作   ${accent("@")} 引用文件   ${accent("/")} 命令   ${muted("Ctrl+J 换行")}`);
		}
		scroll.scrollToEnd();
		refresh();
	}
	function subscribe() {
		return session.agent.subscribe((event) => {
			transcript.accept(event);
			if (event.type === "tool_execution_end" && (event.toolName === "bash" || event.toolName === "powershell"))
				refreshBranch();
			if (event.type === "message_end" || event.type === "turn_end") refresh();
			else ui.requestRender();
		});
	}
	let unsubscribe = subscribe();

	/** 先构造新会话，成功后再切换订阅，防止初始化失败时旧会话失去事件接收方。 */
	async function replace(manager: SessionManager, model: Options["model"], level?: ThinkingLevel) {
		const next = { ...options, sessionManager: manager, model, thinkingLevel: level };
		const replacement = createCodingAgent(next);
		const previous = session;
		unsubscribe();
		options = next;
		session = replacement;
		unsubscribe = subscribe();
		await previous.dispose();
		showHistory();
	}

	function dismiss() {
		menu = undefined;
		showingDiff = false;
		controls.clear();
		controls.addChild(editor);
		ui.setLayoutRoot(layout);
		ui.setFocus(editor);
		ui.requestRender();
	}

	function select(command: string, items: SelectItem[], current?: string) {
		if (!items.length) throw new Error("没有可用选项");
		const list = new SelectList(items, Math.min(9, Math.max(2, ui.terminal.rows - 6)), menuTheme, {
			maxPrimaryColumnWidth: 60,
		});
		list.setSelectedIndex(
			Math.max(
				0,
				items.findIndex((item) => item.value === current),
			),
		);
		list.onCancel = dismiss;
		list.onSelect = (item) => {
			dismiss();
			submit(`/${command} ${item.value}`);
		};
		menu = list;
		controls.clear();
		controls.addChild(new Text(accent.bold(`/${command}`) + muted("   ↑ ↓ 选择   Enter 确定   Esc 返回"), 1, 0));
		controls.addChild(list);
		ui.setFocus(list);
		ui.requestRender();
	}

	async function command(name: string, arg: string, cancel: AbortSignal) {
		const manager = session.sessionManager;
		const state = session.agent.state;
		const model = options.model;
		const id = `${model.provider}/${model.id}`;
		switch (name) {
			case "help":
				transcript.note(
					"\n" +
						accent.bold("Commands") +
						"\n" +
						commands
							.map(
								(c) =>
									accent(`/${c.name}`.padEnd(12)) +
									c.description +
									(c.argumentHint ? muted(`  ${c.argumentHint}`) : ""),
							)
							.join("\n") +
						'\n\n@path 或 @"file name" 引用文件 · Tab 补全 · ↑↓ 历史\nCtrl+J / Shift+Enter 换行 · PgUp/PgDn 滚动 · Ctrl+C 中断',
				);
				break;
			case "clear":
				transcript.clear();
				break;
			case "context":
				transcript.note(accent(stats.context) + muted(`  ·  ${state.messages.length} messages`));
				break;
			case "usage": {
				const rows = getUsageCostBreakdown(manager.getEntries()).map(
					(row) => `${clean(row.key)}   ${row.tokens} tokens   $${row.cost.toFixed(4)}`,
				);
				transcript.note(`${accent(stats.usage)}\n${rows.join("\n")}`);
				break;
			}
			case "status":
				transcript.note(
					clean(
						[
							`Model    ${id}  (${state.thinkingLevel})`,
							`Cwd      ${cwd}`,
							`Session  ${manager.getSessionFile() ?? "in memory"}`,
							`Tools    ${state.tools.map((t) => t.name).join(", ")}`,
							stats.context,
							stats.usage,
						].join("\n"),
					),
				);
				break;
			case "diff": {
				const diff = await workingDiff(cwd, cancel, arg);
				cancel.throwIfAborted();
				const view = new ScrollView(new Text(colorDiff(diff), 1, 0), { primary: true, scrollbar: "auto" });
				showingDiff = true;
				ui.setLayoutRoot(
					new VStack([
						header,
						{ component: view, basis: 0, grow: 1 },
						bar(() => `${accent("Git diff")}   PgUp/PgDn 滚动   Esc 返回`),
					]),
				);
				ui.setFocus(null);
				break;
			}
			case "new":
				await replace(
					manager.isPersisted() ? SessionManager.create(cwd, dir) : SessionManager.inMemory(cwd),
					model,
					state.thinkingLevel,
				);
				break;
			case "resume": {
				if (!manager.isPersisted()) throw new Error("--no-session 模式不能恢复磁盘会话");
				if (!arg) {
					const entries = await SessionManager.list(cwd, dir, undefined, cancel);
					cancel.throwIfAborted();
					select(
						name,
						entries.map((e) => ({
							value: e.path,
							label: clean(e.name || e.firstMessage || e.id)
								.split("\n")[0]
								.slice(0, 80),
							description: e.modified.toLocaleString(),
						})),
						manager.getSessionFile(),
					);
					break;
				}
				const path = resolve(cwd, arg);
				if (!existsSync(path)) throw new Error("找不到会话文件");
				const saved = SessionManager.open(path, dir);
				if (!pathsEqual(saved.getCwd(), cwd)) throw new Error("请在原工作目录恢复会话");
				const selection = saved.buildSessionContext().model;
				const target = selection ? runtime.getModel(selection.provider, selection.modelId) : model;
				if (!target) throw new Error("保存的模型不可用");
				await replace(saved, target);
				break;
			}
			case "model": {
				const available = await runtime.getAvailable(undefined, { signal: cancel });
				cancel.throwIfAborted();
				if (!arg) {
					select(
						name,
						available.map((m) => ({
							value: `${m.provider}/${m.id}`,
							label: clean(`${m.provider}/${m.id}`),
							description: clean(m.name),
						})),
						id,
					);
					break;
				}
				const target = available.find((m) => `${m.provider}/${m.id}` === arg);
				if (!target) throw new Error("模型不可用，请用 /model 查看列表");
				await replace(manager, target, state.thinkingLevel);
				break;
			}
			case "thinking": {
				const levels = getSupportedThinkingLevels(model);
				if (!arg)
					select(
						name,
						levels.map((level) => ({ value: level, label: level })),
						state.thinkingLevel,
					);
				else {
					if (!isValidThinkingLevel(arg) || !levels.includes(arg))
						throw new Error(`支持的级别  ${levels.join(", ")}`);
					await replace(manager, model, arg);
				}
				break;
			}
			case "compact": {
				const messages = await compactSessionContext(
					{ context: state, model, thinkingLevel: state.thinkingLevel },
					manager,
					options,
					cancel,
					"manual",
				);
				if (messages) {
					state.messages = messages;
					refresh();
					transcript.note(accent(`已压缩  ${stats.context}`));
				} else transcript.note(muted("暂无可压缩的历史"));
				break;
			}
			default:
				throw new Error("未知命令，请输入 /help");
		}
	}

	function interrupt() {
		operation?.abort();
		session.abort();
	}
	function exit() {
		closed = true;
		interrupt();
		finish();
	}
	/** 区分本地命令、任务和执行中的补充指令。忙碌时保留尚不能提交的草稿。 */
	function submit(raw: string) {
		const text = raw.trim();
		if (!text || closed) return;
		if (text === "/exit") {
			exit();
			return;
		}
		const slash = text.match(/^\/([^\s]+)(?:\s+([\s\S]*))?$/);
		scroll.scrollToEnd();
		if (operation) {
			if (!slash && session.agent.state.isStreaming && !/(?:^|\s)@/.test(text)) {
				session.steer(text);
				transcript.note(muted("已加入下一轮"));
			} else {
				editor.setText(raw);
				transcript.note(muted("任务执行中，请等待结束或按 Ctrl+C 中断"));
			}
			ui.requestRender();
			return;
		}
		editor.addToHistory(text);
		const controller = new AbortController();
		operation = controller;
		activity = slash ? clean(`/${slash[1]}`) : "Working";
		ui.requestRender();
		const run = async () => {
			if (slash) return command(slash[1], slash[2] ?? "", controller.signal);
			let prompt: string;
			try {
				prompt = await attachFiles(text, cwd);
			} catch (error) {
				if (!editor.getText()) editor.setText(raw);
				throw error;
			}
			controller.signal.throwIfAborted();
			await session.prompt(prompt);
		};
		running = run()
			.catch((error) => {
				if (!controller.signal.aborted)
					transcript.note(chalk.red(clean(error instanceof Error ? error.message : String(error))));
			})
			.finally(() => {
				if (controller.signal.aborted && !closed) transcript.note(muted("已中断"));
				operation = undefined;
				activity = "";
				if (!closed) refresh();
			});
	}

	editor.onSubmit = submit;
	ui.addInputListener((data) => {
		if (isKeyRelease(data)) return;
		const kb = getKeybindings();
		if (showingDiff && kb.matches(data, "tui.select.cancel")) {
			dismiss();
			return { consume: true };
		}
		if (menu || !kb.matches(data, "tui.input.copy")) return;
		if (operation) interrupt();
		else if (editor.getText()) editor.setText("");
		else exit();
		ui.requestRender();
		return { consume: true };
	});
	ui.setLayoutRoot(layout);
	ui.setFocus(editor);
	signal.throwIfAborted();
	signal.addEventListener("abort", exit, { once: true });
	try {
		ui.start();
		showHistory();
		refreshBranch();
		await done;
		// 交还终端前先处理残留按键，避免按键释放序列泄漏到外层 Shell。
		await ui.terminal.drainInput();
	} finally {
		signal.removeEventListener("abort", exit);
		unsubscribe();
		ui.stop();
		await running;
		await Promise.all([session.dispose(), readingBranch]);
	}
}
