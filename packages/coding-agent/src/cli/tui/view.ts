import type { AgentEvent, AgentMessage } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, ToolResultMessage } from "@earendil-works/pi-ai";
import {
	Container,
	Markdown,
	type MarkdownTheme,
	replaceControlCharacters,
	type SelectListTheme,
	stripTerminalSequences,
	Text,
	truncateToWidth,
} from "@earendil-works/pi-tui";
import chalk from "chalk";
import { originalPrompt } from "./files.ts";

export const accent = chalk.hex("#61D6C6");
export const muted = chalk.hex("#8997AB");
const gold = chalk.hex("#EBC17C");
const violet = chalk.hex("#C1A4FF");

export const menuTheme: SelectListTheme = {
	selectedPrefix: accent,
	selectedText: accent.bold,
	description: muted,
	scrollInfo: muted,
	noMatch: gold,
};

// Terminal controls in model text, filenames and tool output must never reach the terminal.
export function clean(text: string): string {
	return stripTerminalSequences(text)
		.replace(/\r\n?/g, "\n")
		.replaceAll("\t", "    ")
		.split("\n")
		.map(replaceControlCharacters)
		.join("\n");
}

export function bar(value: () => string) {
	return {
		invalidate() {},
		render(width: number) {
			return [truncateToWidth(` ${value()}`, width)];
		},
	};
}

export function colorDiff(diff: string): string {
	return clean(diff)
		.split("\n")
		.map((line) => {
			if (line.startsWith("diff --git") || line.startsWith("@@")) return accent.bold(line);
			if (line.startsWith("+")) return chalk.green(line);
			if (line.startsWith("-")) return chalk.red(line);
			return muted(line);
		})
		.join("\n");
}

// A small lexical highlighter for the common tokens in code fences.
function highlight(code: string, language?: string): string[] {
	if (language === "diff" || language === "patch") return colorDiff(code).split("\n");
	const tokens =
		/\/\/.*|#.*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\b(?:async|await|break|case|catch|class|const|continue|def|elif|else|enum|export|extends|false|fn|for|from|function|if|import|in|interface|let|new|null|None|pub|return|static|struct|switch|throw|true|try|type|var|while|yield)\b|\b\d+(?:\.\d+)?\b/g;
	return code.split("\n").map((line) =>
		line.replace(tokens, (token) => {
			if (token.startsWith("/") || token.startsWith("#")) return muted(token);
			if (token.startsWith('"') || token.startsWith("'")) return chalk.green(token);
			return /^\d/.test(token) ? gold(token) : violet(token);
		}),
	);
}

const markdownTheme: MarkdownTheme = {
	heading: accent.bold,
	link: chalk.cyan.underline,
	linkUrl: muted,
	code: gold,
	codeBlock: chalk.white,
	codeBlockBorder: muted,
	quote: muted.italic,
	quoteBorder: accent,
	hr: muted,
	listBullet: accent,
	bold: chalk.bold,
	italic: chalk.italic,
	strikethrough: chalk.strikethrough,
	underline: chalk.underline,
	highlightCode: highlight,
};

function preview(text: string, limit = 12): string {
	const lines = clean(text.slice(0, 5000)).split("\n");
	const shown = lines.slice(0, limit).join("\n");
	return shown + (lines.length > limit || text.length > 5000 ? muted("\n… truncated") : "");
}

function toolSummary(name: string, args: unknown): string {
	if (!args || typeof args !== "object") return clean(name);
	const fields = Object.entries(args).map(([key, value]) => {
		if (key === "content" && typeof value === "string") return `${value.length} chars`;
		if (key === "edits" && Array.isArray(value)) return `${value.length} edits`;
		const raw = typeof value === "string" ? value : JSON.stringify(value);
		return key === "path" || key === "command" ? raw : `${key}=${raw}`;
	});
	return clean(`${name}  ${fields.join("  ")}`).slice(0, 800);
}

function resultPreview(message: ToolResultMessage): string {
	const text = message.content.map((block) => (block.type === "text" ? block.text : "[image]")).join("\n");
	const details: unknown = message.details;
	if (
		!message.isError &&
		details &&
		typeof details === "object" &&
		"diff" in details &&
		typeof details.diff === "string"
	) {
		return colorDiff(preview(details.diff, 36)) + muted("\n/diff  ·  working tree");
	}
	return message.isError ? chalk.red(preview(text)) : muted(preview(text));
}

function partialOutput(result: unknown): string {
	if (!result || typeof result !== "object" || !("content" in result) || !Array.isArray(result.content)) return "";
	const output: string[] = [];
	for (const part of result.content)
		if (part?.type === "text" && typeof part.text === "string") output.push(part.text);
	return clean(output.join("\n").slice(-1500)).split("\n").slice(-5).join("\n");
}

class Response extends Container {
	private readonly thinking = new Text("", 2, 0);
	private readonly answer = new Markdown("", 1, 0, markdownTheme);
	constructor() {
		super();
		this.addChild(new Text(`\n${accent.bold("Pi")}`, 1, 0));
		this.addChild(this.thinking);
		this.addChild(this.answer);
	}
	// Coalesce partial messages between frames before parsing Markdown and filtering controls.
	pending?: AssistantMessage;

	override render(width: number) {
		if (!this.pending) return super.render(width);
		const message = this.pending;
		this.pending = undefined;
		const thoughts: string[] = [];
		const text: string[] = [];
		for (const block of message.content) {
			if (block.type === "thinking" && !block.redacted && block.thinking) thoughts.push(block.thinking);
			if (block.type === "text") text.push(block.text);
		}
		this.thinking.setText(thoughts.length ? muted.italic(`Thinking  ${clean(thoughts.join("\n"))}`) : "");
		this.answer.setText(clean(text.join("")));
		return super.render(width);
	}
}

export class Transcript extends Container {
	private response?: Response;
	private readonly calls = new Map<string, { line: Text; output: Text; summary: string; elapsed?: number }>();

	override clear() {
		super.clear();
		this.response = undefined;
		this.calls.clear();
	}

	note(text: string) {
		this.addChild(new Text(text, 1, 0));
	}

	private tool(id: string, name: string, args?: unknown) {
		const summary = toolSummary(name, args);
		const line = new Text(gold("  …  ") + summary, 0, 0);
		const output = new Text("", 4, 0);
		this.calls.set(id, { line, output, summary });
		this.addChild(line);
		this.addChild(output);
	}

	private message(message: AgentMessage, replay: boolean) {
		switch (message.role) {
			case "user": {
				const text =
					typeof message.content === "string"
						? message.content
						: message.content.map((block) => (block.type === "text" ? block.text : "[image]")).join("\n");
				this.note(`\n${violet.bold("You  ")}${clean(originalPrompt(text))}`);
				break;
			}
			case "assistant": {
				if (!this.response) {
					this.response = new Response();
					this.addChild(this.response);
				}
				this.response.pending = message;
				this.response = undefined;
				if (replay) {
					for (const block of message.content)
						if (block.type === "toolCall") this.tool(block.id, block.name, block.arguments);
					if (message.stopReason === "error")
						this.note(chalk.red(clean(message.errorMessage ?? "Request failed")));
				}
				break;
			}
			case "toolResult": {
				const call = this.calls.get(message.toolCallId);
				if (!call) {
					this.note(resultPreview(message));
					break;
				}
				const duration = call.elapsed === undefined ? "" : muted(`  ${Math.round(call.elapsed)} ms`);
				call.line.setText((message.isError ? chalk.red("  ×  ") : accent("  ✓  ")) + call.summary + duration);
				call.output.setText(resultPreview(message));
				this.calls.delete(message.toolCallId);
				break;
			}
			case "compactionSummary":
				this.note(muted(`Session summary\n${preview(message.summary)}`));
				break;
		}
	}

	restore(messages: AgentMessage[]) {
		this.clear();
		if (messages.length > 80) this.note(muted("Showing the most recent 80 messages"));
		for (const message of messages.slice(-80)) this.message(message, true);
		this.calls.clear();
	}

	accept(event: AgentEvent) {
		switch (event.type) {
			case "message_update":
				if (event.message.role === "assistant") {
					if (!this.response) {
						this.response = new Response();
						this.addChild(this.response);
					}
					this.response.pending = event.message;
				}
				break;
			case "message_end":
				this.message(event.message, false);
				break;
			case "tool_execution_start":
				this.tool(event.toolCallId, event.toolName, event.args);
				break;
			case "tool_execution_update":
				this.calls.get(event.toolCallId)?.output.setText(muted(partialOutput(event.partialResult)));
				break;
			case "tool_execution_end": {
				const call = this.calls.get(event.toolCallId);
				if (call) call.elapsed = event.durationMs;
				break;
			}
		}
	}
}
