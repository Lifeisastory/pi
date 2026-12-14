import { stat as fsStat } from "node:fs/promises";
import { createInterface } from "node:readline";
import { spawn } from "child_process";
import path from "path";
import { type Static, Type } from "typebox";
import { ensureTool } from "../../utils/tools-manager.ts";
import { findExisting, isAbsence, localEntry, lookupFailure, readCandidates } from "./path-utils.ts";
import {
	DEFAULT_MAX_BYTES,
	formatSize,
	GREP_MAX_LINE_LENGTH,
	type TruncationResult,
	truncateHead,
	truncateLine,
} from "./truncate.ts";
import type { BuiltInTool } from "./types.ts";

const grepSchema = Type.Object({
	pattern: Type.String({ description: "Search pattern (regex or literal string)" }),
	path: Type.Optional(Type.String({ description: "Directory or file to search (default: current directory)" })),
	glob: Type.Optional(
		Type.String({
			description:
				"Filter files by glob pattern relative to path, e.g. 'src/**/*.ts'. Without '/', e.g. '*.ts', it matches file names at any depth",
		}),
	),
	ignoreCase: Type.Optional(Type.Boolean({ description: "Case-insensitive search (default: false)" })),
	literal: Type.Optional(
		Type.Boolean({ description: "Treat pattern as literal string instead of regex (default: false)" }),
	),
	context: Type.Optional(
		Type.Number({ description: "Number of lines to show before and after each match (default: 0)" }),
	),
	limit: Type.Optional(Type.Number({ description: "Maximum number of matches to return (default: 100)" })),
});

export const grepToolSystemPromptContribution = {
	snippet: "Search file contents for patterns (respects .gitignore)",
	guidelines: [],
} as const;

export type GrepToolInput = Static<typeof grepSchema>;
const DEFAULT_LIMIT = 100;

export interface GrepToolDetails {
	truncation?: TruncationResult;
	matchLimitReached?: number;
	linesTruncated?: boolean;
}

/**
 * grep 工具的可替换操作。搜索本身始终使用本地 ripgrep。要远程搜索，请覆盖工具的 execute()。
 */
export interface GrepOperations {
	/**
	 * 检查路径是否指向目录。路径不存在时抛出 `code` 为 `ENOENT` 的错误。
	 * 只有此时工具才会尝试 Unicode 空格和 macOS 截图文件名等其他拼写。
	 */
	isDirectory: (absolutePath: string) => Promise<boolean> | boolean;
	/**
	 * @deprecated 已忽略。上下文行直接来自 ripgrep。要远程搜索，请覆盖工具的 execute()。
	 */
	readFile?: (absolutePath: string) => Promise<string> | string;
}

const defaultGrepOperations: GrepOperations = {
	isDirectory: async (p) => (await fsStat(p)).isDirectory(),
};

type RgText = { text?: string; bytes?: string };

/** 解码 ripgrep 的 JSON 文本字段（路径或文本行）。非 UTF-8 数据以 Base64 编码存放在 `bytes` 中。 */
function decodeRgText(data: RgText | undefined): string {
	if (typeof data?.text === "string") return data.text;
	if (typeof data?.bytes === "string") return Buffer.from(data.bytes, "base64").toString("utf-8");
	return "";
}

export interface GrepToolOptions {
	/** grep 的自定义操作，默认使用本地文件系统和 ripgrep。 */
	operations?: GrepOperations;
}

export function createGrepTool(
	cwd: string,
	options?: GrepToolOptions,
): BuiltInTool<typeof grepSchema, GrepToolDetails | undefined> {
	const customOps = options?.operations;
	return {
		name: "grep",
		label: "grep",
		description: `Search file contents for a pattern. Returns matching lines with file paths and line numbers. Respects .gitignore. Output is truncated to ${DEFAULT_LIMIT} matches or ${DEFAULT_MAX_BYTES / 1024}KB (whichever is hit first). Long lines are truncated to ${GREP_MAX_LINE_LENGTH} chars.`,
		promptSnippet: grepToolSystemPromptContribution.snippet,
		parameters: grepSchema,
		async execute(
			_toolCallId,
			{
				pattern,
				path: searchDir,
				glob,
				ignoreCase,
				literal,
				context,
				limit,
			}: {
				pattern: string;
				path?: string;
				glob?: string;
				ignoreCase?: boolean;
				literal?: boolean;
				context?: number;
				limit?: number;
			},
			signal?: AbortSignal,
			_onUpdate?,
			ctx?,
		) {
			return new Promise((resolve, reject) => {
				if (signal?.aborted) {
					reject(new Error("Operation aborted"));
					return;
				}
				let settled = false;
				const settle = (fn: () => void) => {
					if (!settled) {
						settled = true;
						fn();
					}
				};
				// 每次访问文件系统前都检查是否已中止。若已中止则拒绝请求并结束搜索。
				const stoppedByAbort = (): boolean => {
					if (!signal?.aborted) return false;
					settle(() => reject(new Error("Operation aborted")));
					return true;
				};

				(async () => {
					try {
						const rgPath = await ensureTool("rg");
						if (!rgPath) {
							settle(() => reject(new Error("ripgrep (rg) is not available and could not be downloaded")));
							return;
						}

						if (stoppedByAbort()) return;

						const ops = customOps ?? defaultGrepOperations;
						// 自定义 `isDirectory` 在路径不存在时抛出 ENOENT，查找过程会保留它的检查结果。本地先用 lstat 定位条目，
						// 再判断是否为目录。
						const lookup = await findExisting<boolean | "entry" | "link">(
							readCandidates(searchDir || ".", ctx?.cwd || cwd),
							customOps ? (candidate) => ops.isDirectory(candidate) : localEntry,
							signal,
						);
						if (stoppedByAbort()) return;
						const searchPath = lookup.candidate.absolutePath;
						if (lookup.kind === "missing") {
							settle(() => reject(new Error(`Path not found: ${searchPath}`)));
							return;
						}
						if (lookup.kind === "failed") {
							settle(() => reject(lookupFailure(lookup.candidate, lookup.error)));
							return;
						}
						let isDirectory: boolean;
						if (lookup.kind === "found" && typeof lookup.answer === "boolean") {
							isDirectory = lookup.answer;
						} else {
							try {
								isDirectory = await ops.isDirectory(searchPath);
							} catch (error) {
								settle(() =>
									reject(
										isAbsence(error)
											? new Error(`Path not found: ${searchPath}`)
											: lookupFailure(lookup.candidate, error),
									),
								);
								return;
							}
							if (stoppedByAbort()) return;
						}

						// 限制数值范围，避免 String() 生成 rg 不接受的科学计数法。
						const contextValue =
							context && context > 0 ? Math.min(Math.floor(context), Number.MAX_SAFE_INTEGER) : 0;
						const effectiveLimit = Math.max(1, Math.floor(limit ?? DEFAULT_LIMIT));
						const formatPath = (filePath: string): string => {
							if (isDirectory) {
								const relative = path.relative(searchPath, path.resolve(searchPath, filePath));
								if (relative && !relative.startsWith("..")) {
									return relative.replace(/\\/g, "/");
								}
							}
							return path.basename(filePath);
						};

						// --no-config 使字面量匹配、通配模式和条数上限等行为不受 RIPGREP_CONFIG_PATH 等用户配置影响。
						// 用户仍可直接在 Bash 中自定义搜索。
						const args: string[] = ["--no-config", "--json", "--line-number", "--color=never", "--hidden"];
						if (ignoreCase) args.push("--ignore-case");
						if (literal) args.push("--fixed-strings");
						// rg 不会匹配起始的 "./"（如 "./src/*.ts"），故将其去掉。保留 "!" 的取反含义。
						if (glob) args.push("--glob", glob.replace(/^(!?)(?:\.\/)+/, "$1"));
						// rg 通过 `context` 事件提供周围行，这里无需再次读取匹配的文件（#9276）。
						if (contextValue > 0) args.push("--context", String(contextValue));
						// rg 以自身 cwd 为 --glob 的匹配根目录，因此在 searchPath 内执行目录搜索（#11807）。
						// 搜索目标使用 "."。rg 会将 cwd 转为真实路径，若传入绝对路径，
						// 指向符号链接的 searchPath（如 macOS 的 /tmp）可能落在匹配根目录之外。
						args.push("--", pattern, isDirectory ? "." : searchPath);

						const child = spawn(rgPath, args, {
							cwd: isDirectory ? searchPath : undefined,
							stdio: ["ignore", "pipe", "pipe"],
						});
						const rl = createInterface({ input: child.stdout });
						let stderr = "";
						let matchCount = 0;
						let matchLimitReached = false;
						let linesTruncated = false;
						let aborted = false;
						let killedDueToLimit = false;
						const outputLines: string[] = [];

						const cleanup = () => {
							rl.close();
							signal?.removeEventListener("abort", onAbort);
						};
						const stopChild = (dueToLimit = false) => {
							if (!child.killed) {
								killedDueToLimit = dueToLimit;
								child.kill();
							}
						};
						const onAbort = () => {
							aborted = true;
							stopChild();
						};
						signal?.addEventListener("abort", onAbort, { once: true });
						child.stderr?.on("data", (chunk) => {
							stderr += chunk.toString();
						});

						// 完整输出的大小，含超出字节上限后只计数、不存储的行。
						let outputBytes = 0;
						let outputLineCount = 0;
						let lastFile: string | undefined;
						// 在最后一个允许的匹配处设置。仍接收 rg 随后发来的上下文，最多保留到 trailingContextEnd。只有再见到一个匹配，
						// 才提示已达到上限。
						let limitHit = false;
						let trailingContextEnd = 0;
						let done = false;
						const finish = () => {
							done = true;
							stopChild(true);
						};
						const pushLine = (filePath: string, lineNumber: number, lineText: string, isMatch: boolean) => {
							lastFile = filePath;
							const relativePath = formatPath(filePath);
							// 只移除行尾换行符。与 read 一样，行内单独的 CR 是正文的一部分。
							const sanitized = lineText.replace(/\r?\n?$/, "");
							// 截断过长的行，控制 grep 输出长度。
							const { text: truncatedText, wasTruncated } = truncateLine(sanitized);
							if (wasTruncated) linesTruncated = true;
							const line = isMatch
								? `${relativePath}:${lineNumber}: ${truncatedText}`
								: `${relativePath}-${lineNumber}- ${truncatedText}`;
							// 超出字节上限的部分最终会被丢弃，因此只计数、不存储（#9276）。outputBytes 为每行计入换行符，实际拼接后会少一个。
							if (outputBytes - 1 <= DEFAULT_MAX_BYTES) outputLines.push(line);
							outputBytes += Buffer.byteLength(line, "utf-8") + 1;
							outputLineCount++;
						};

						rl.on("line", (line) => {
							if (done || !line.trim()) return;
							let event: { type: string; data?: { path?: RgText; lines?: RgText; line_number?: number } };
							try {
								event = JSON.parse(line);
							} catch {
								return;
							}
							const isMatch = event.type === "match";
							if (!isMatch && event.type !== "context") return;
							const filePath = decodeRgText(event.data?.path);
							const lineNumber = event.data?.line_number;
							if (!filePath || typeof lineNumber !== "number") return;
							const lineText = decodeRgText(event.data?.lines);
							if (!limitHit) {
								pushLine(filePath, lineNumber, lineText, isMatch);
								if (!isMatch) return;
								matchCount++;
								if (matchCount >= effectiveLimit) {
									limitHit = true;
									trailingContextEnd = lineNumber + contextValue;
								}
								return;
							}
							const inWindow = filePath === lastFile && lineNumber <= trailingContextEnd;
							// 最后一个匹配后面的上下文里若还有匹配，按上下文行显示。
							if (inWindow) pushLine(filePath, lineNumber, lineText, false);
							// 只有出现额外的匹配，才能确认上限导致结果被截断。
							if (isMatch) matchLimitReached = true;
							if (matchLimitReached && !(inWindow && lineNumber < trailingContextEnd)) finish();
						});

						child.on("error", (error) => {
							cleanup();
							settle(() => reject(new Error(`Failed to run ripgrep: ${error.message}`)));
						});
						child.on("close", (code) => {
							cleanup();
							if (aborted) {
								settle(() => reject(new Error("Operation aborted")));
								return;
							}
							if (!killedDueToLimit && code !== 0 && code !== 1) {
								const errorMsg = stderr.trim() || `ripgrep exited with code ${code}`;
								settle(() => reject(new Error(errorMsg)));
								return;
							}
							if (matchCount === 0) {
								settle(() =>
									resolve({ content: [{ type: "text", text: "No matches found" }], details: undefined }),
								);
								return;
							}

							const rawOutput = outputLines.join("\n");
							// 按字节数截断。匹配数量已有上限，无需再单独限制行数。
							const truncation = truncateHead(rawOutput, { maxLines: Number.MAX_SAFE_INTEGER });
							truncation.totalLines = outputLineCount;
							truncation.totalBytes = outputBytes - 1;
							let output = truncation.content;
							const details: GrepToolDetails = {};
							// 对输出截断或匹配数超限的情况给出处理建议。
							const notices: string[] = [];
							if (matchLimitReached) {
								notices.push(
									`${effectiveLimit} matches limit reached. Use limit=${effectiveLimit * 2} for more, or refine pattern`,
								);
								details.matchLimitReached = effectiveLimit;
							}
							if (truncation.truncated) {
								notices.push(`${formatSize(DEFAULT_MAX_BYTES)} limit reached`);
								details.truncation = truncation;
							}
							if (linesTruncated) {
								notices.push(
									`Some lines truncated to ${GREP_MAX_LINE_LENGTH} chars. Use read tool to see full lines`,
								);
								details.linesTruncated = true;
							}
							if (notices.length > 0) output += `\n\n[${notices.join(". ")}]`;
							settle(() =>
								resolve({
									content: [{ type: "text", text: output }],
									details: Object.keys(details).length > 0 ? details : undefined,
								}),
							);
						});
					} catch (err) {
						settle(() => reject(err as Error));
					}
				})();
			});
		},
	};
}
