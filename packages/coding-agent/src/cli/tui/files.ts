import { execFile } from "node:child_process";
import { open, readdir, realpath, stat } from "node:fs/promises";
import { relative, resolve } from "node:path";
import { promisify } from "node:util";
import {
	type AutocompleteSuggestions,
	CombinedAutocompleteProvider,
	fuzzyFilter,
	type SlashCommand,
} from "@earendil-works/pi-tui";
import { isPathWithin } from "../../utils/paths.ts";
import { getToolPath } from "../../utils/tools-manager.ts";

const execute = promisify(execFile);
const attachmentLimit = 128 * 1024;
const attachmentHeader = "\n\n<attached-files>\n";

export function originalPrompt(text: string): string {
	const index = text.indexOf(attachmentHeader);
	return index < 0 ? text : text.slice(0, index);
}

/** Only explicit references from the submitted input are expanded, never nested file contents. */
export async function attachFiles(text: string, cwd: string): Promise<string> {
	const files = new Map<string, string>();
	let remaining = attachmentLimit;
	for (const match of text.matchAll(/(?:^|\s)@(?:"([^"\n]+)"|([^\s@"'`]+))/gu)) {
		const name = match[1] ?? match[2].replace(/[，。！？、,;:!?）)]+$/u, "");
		if (!name) continue;
		const target = resolve(cwd, name);
		if (!isPathWithin(cwd, target)) throw new Error(`Outside working directory: ${name}`);
		const file = await realpath(target);
		if (!isPathWithin(await realpath(cwd), file)) throw new Error(`Outside working directory: ${name}`);
		if (files.has(file)) continue;
		if (files.size >= 16) throw new Error("Attach at most 16 files at a time.");
		if (!(await stat(file)).isFile()) throw new Error(`Expected a regular file: ${name}`);
		const handle = await open(file, "r");
		try {
			const size = (await handle.stat()).size;
			if (size > remaining) throw new Error("Attachments exceed 128 KiB. Ask the agent to read a range instead.");
			const buffer = Buffer.alloc(size);
			let offset = 0;
			while (offset < size) {
				const { bytesRead } = await handle.read(buffer, offset, size - offset);
				if (!bytesRead) break;
				offset += bytesRead;
			}
			const content = new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, offset));
			if (content.includes("\0")) throw new Error(`Expected UTF-8 text: ${name}`);
			remaining -= offset;
			files.set(file, JSON.stringify({ path: relative(cwd, target), content }));
		} finally {
			await handle.close();
		}
	}
	return files.size ? `${text}${attachmentHeader}${[...files.values()].join("\n")}\n</attached-files>` : text;
}

export function completions(commands: SlashCommand[], cwd: string): CombinedAutocompleteProvider {
	const fd = getToolPath("fd");
	if (fd) return new CombinedAutocompleteProvider(commands, cwd, fd);
	// Without fd, complete one directory at a time without installing a binary.
	class DirectoryCompletion extends CombinedAutocompleteProvider {
		override async getSuggestions(
			lines: string[],
			row: number,
			col: number,
			options: { signal: AbortSignal; force?: boolean },
		): Promise<AutocompleteSuggestions | null> {
			const match = lines[row].slice(0, col).match(/(?:^|\s)(@(?:"[^"]*|[^\s"]*))$/u);
			if (!match) return super.getSuggestions(lines, row, col, options);
			const prefix = match[1];
			const query = prefix.slice(prefix.startsWith('@"') ? 2 : 1).replaceAll("\\", "/");
			const base = query.slice(0, query.lastIndexOf("/") + 1);
			const directory = resolve(cwd, base);
			if (!isPathWithin(cwd, directory)) return null;
			const names = await readdir(directory, { withFileTypes: true }).catch(() => []);
			if (options.signal.aborted) return null;
			const items = fuzzyFilter(
				names.filter((e) => e.name !== ".git" && (e.isFile() || e.isDirectory())),
				query.slice(base.length),
				(e) => e.name,
			)
				.slice(0, 20)
				.map((e) => {
					const label = base + e.name + (e.isDirectory() ? "/" : "");
					return { label, value: /\s/.test(label) ? `@"${label}"` : `@${label}` };
				});
			return items.length ? { prefix, items } : null;
		}
	}
	return new DirectoryCompletion(commands, cwd);
}

export async function branchName(cwd: string): Promise<string> {
	try {
		return (
			await execute("git", ["branch", "--show-current"], { cwd, timeout: 2000, windowsHide: true })
		).stdout.trim();
	} catch {
		return "";
	}
}

/** Show staged and unstaged edits together. Never invoke external diff programs or text converters. */
export async function workingDiff(cwd: string, signal: AbortSignal, path = ""): Promise<string> {
	const target = resolve(cwd, path);
	if (!isPathWithin(cwd, target)) throw new Error("只能查看当前工作目录内的差异");
	const file = relative(cwd, target) || ".";
	const git = async (...args: string[]) => {
		try {
			return (
				await execute("git", ["--literal-pathspecs", ...args], {
					cwd,
					signal,
					timeout: 10000,
					maxBuffer: 2 * 1024 * 1024,
					windowsHide: true,
				})
			).stdout;
		} catch (error) {
			if (error instanceof Error && "code" in error && error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
				throw new Error("Git 输出超过 2 MiB，请用 /diff path 限定文件或目录");
			}
			throw error;
		}
	};
	const args = ["-c", "core.quotepath=false", "diff", "--no-color", "--no-ext-diff", "--no-textconv", "--relative"];
	const inside = await git("rev-parse", "--is-inside-work-tree").catch(() => "");
	signal.throwIfAborted();
	if (inside.trim() !== "true") throw new Error("当前目录没有可用的 Git 工作区");
	const head = await git("rev-parse", "--verify", "--quiet", "HEAD").catch(() => "");
	const diff = head
		? await git(...args, "HEAD", "--", file)
		: (await git(...args, "--cached", "--", file)) + (await git(...args, "--", file));
	const untracked = await git("ls-files", "--others", "--exclude-standard", "-z", "--", file);
	const paths = untracked.split("\0").filter(Boolean);
	const additions = paths.slice(0, 40).map((path) => `+ untracked  ${path}`);
	if (paths.length > additions.length) additions.push(`… and ${paths.length - additions.length} more`);
	return [diff.trimEnd(), additions.join("\n")].filter(Boolean).join("\n\n") || "No changes in this directory.";
}
