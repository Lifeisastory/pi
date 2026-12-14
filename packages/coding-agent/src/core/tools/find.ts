import { createInterface } from "node:readline";
import { spawn } from "child_process";
import { Minimatch } from "minimatch";
import path from "path";
import { type Static, Type } from "typebox";
import { ensureTool } from "../../utils/tools-manager.ts";
import { existing, findExisting, localEntry, lookupFailure, pathExists, readCandidates } from "./path-utils.ts";
import { DEFAULT_MAX_BYTES, formatSize, type TruncationResult, truncateHead } from "./truncate.ts";
import type { BuiltInTool } from "./types.ts";

/** 将 find 的结果转换为相对搜索根目录的路径，并统一使用 POSIX 分隔符。 */
export function relativizeFindResultPath(
	resultPath: string,
	searchPath: string,
	pathModule: path.PlatformPath = path,
): string {
	const hadTrailingSeparator =
		resultPath.endsWith(pathModule.sep) || (pathModule.sep === "\\" && resultPath.endsWith("/"));
	const relativePath = pathModule.isAbsolute(resultPath) ? pathModule.relative(searchPath, resultPath) : resultPath;
	const posixPath = relativePath.split(pathModule.sep).join("/");
	return hadTrailingSeparator && !posixPath.endsWith("/") ? `${posixPath}/` : posixPath;
}

const findSchema = Type.Object({
	pattern: Type.String({
		description:
			"Glob pattern relative to the search directory, e.g. 'src/**/*.ts'. Without '/', e.g. '*.ts', it matches file names at any depth",
	}),
	path: Type.Optional(Type.String({ description: "Directory to search in (default: current directory)" })),
	limit: Type.Optional(Type.Number({ description: "Maximum number of results (default: 1000)" })),
});

export const findToolSystemPromptContribution = {
	snippet: "Find files by glob pattern (respects .gitignore)",
	guidelines: [],
} as const;

export type FindToolInput = Static<typeof findSchema>;

const DEFAULT_LIMIT = 1000;

export interface FindToolDetails {
	truncation?: TruncationResult;
	resultLimitReached?: number;
}

/**
 * find 工具的可替换操作。可委托远程系统搜索文件，例如通过 SSH。
 */
export interface FindOperations {
	/** 检查路径是否存在。 */
	exists: (absolutePath: string) => Promise<boolean> | boolean;
	/** 查找匹配通配模式的文件，返回相对路径或绝对路径。 */
	glob: (pattern: string, cwd: string, options: { ignore: string[]; limit: number }) => Promise<string[]> | string[];
}

const defaultFindOperations: FindOperations = {
	exists: pathExists,
	// 这里只是占位。没有自定义 glob 时，execute() 才会实际运行 fd。
	glob: () => [],
};

export interface FindToolOptions {
	/** find 的自定义操作，默认使用本地文件系统和 fd。 */
	operations?: FindOperations;
}

export function createFindTool(
	cwd: string,
	options?: FindToolOptions,
): BuiltInTool<typeof findSchema, FindToolDetails | undefined> {
	const customOps = options?.operations;
	return {
		name: "find",
		label: "find",
		description: `Search for files by glob pattern. Returns matching file paths relative to the search directory. Respects .gitignore. Output is truncated to ${DEFAULT_LIMIT} results or ${DEFAULT_MAX_BYTES / 1024}KB (whichever is hit first).`,
		promptSnippet: findToolSystemPromptContribution.snippet,
		parameters: findSchema,
		async execute(
			_toolCallId,
			{ pattern, path: searchDir, limit }: { pattern: string; path?: string; limit?: number },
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
				let stopChild: (() => void) | undefined;
				const settle = (fn: () => void) => {
					if (settled) return;
					settled = true;
					signal?.removeEventListener("abort", onAbort);
					stopChild = undefined;
					fn();
				};
				const onAbort = () => {
					stopChild?.();
					settle(() => reject(new Error("Operation aborted")));
				};
				signal?.addEventListener("abort", onAbort, { once: true });

				(async () => {
					try {
						const ops = customOps ?? defaultFindOperations;
						const lookup = await findExisting(
							readCandidates(searchDir || ".", ctx?.cwd || cwd),
							customOps ? existing((candidate) => ops.exists(candidate)) : localEntry,
							signal,
						);
						if (signal?.aborted) {
							settle(() => reject(new Error("Operation aborted")));
							return;
						}
						if (lookup.kind === "failed") {
							settle(() => reject(lookupFailure(lookup.candidate, lookup.error)));
							return;
						}
						const searchPath = lookup.candidate.absolutePath;
						// fd 将 --max-results 0 解释为不设上限，因此小于 1 的限制统一按 1 处理。
						const effectiveLimit = Math.max(1, Math.floor(limit ?? DEFAULT_LIMIT));

						// 自定义操作提供 glob() 时，优先使用它而不运行 fd。
						if (customOps?.glob) {
							const checked = lookup.kind === "found" && lookup.answer === "exists";
							if (lookup.kind === "missing" || (!checked && !(await ops.exists(searchPath)))) {
								settle(() => reject(new Error(`Path not found: ${searchPath}`)));
								return;
							}
							if (signal?.aborted) {
								settle(() => reject(new Error("Operation aborted")));
								return;
							}
							// 多取一项才能区分刚好匹配 N 项与超过 N 项。
							const results = await ops.glob(pattern, searchPath, {
								ignore: ["**/node_modules/**", "**/.git/**"],
								limit: effectiveLimit + 1,
							});
							if (signal?.aborted) {
								settle(() => reject(new Error("Operation aborted")));
								return;
							}
							if (results.length === 0) {
								settle(() =>
									resolve({
										content: [{ type: "text", text: "No files found matching pattern" }],
										details: undefined,
									}),
								);
								return;
							}

							const resultLimitReached = results.length > effectiveLimit;
							// 统一输出相对搜索根目录的路径。
							const relativized = results
								.slice(0, effectiveLimit)
								.map((p) => relativizeFindResultPath(p, searchPath));
							const rawOutput = relativized.join("\n");
							const truncation = truncateHead(rawOutput, { maxLines: Number.MAX_SAFE_INTEGER });
							let resultOutput = truncation.content;
							const details: FindToolDetails = {};
							const notices: string[] = [];
							if (resultLimitReached) {
								notices.push(`${effectiveLimit} results limit reached`);
								details.resultLimitReached = effectiveLimit;
							}
							if (truncation.truncated) {
								notices.push(`${formatSize(DEFAULT_MAX_BYTES)} limit reached`);
								details.truncation = truncation;
							}
							if (notices.length > 0) {
								resultOutput += `\n\n[${notices.join(". ")}]`;
							}
							settle(() =>
								resolve({
									content: [{ type: "text", text: resultOutput }],
									details: Object.keys(details).length > 0 ? details : undefined,
								}),
							);
							return;
						}

						// 默认使用 fd 搜索。
						const fdPath = await ensureTool("fd");
						if (signal?.aborted) {
							settle(() => reject(new Error("Operation aborted")));
							return;
						}
						if (!fdPath) {
							settle(() => reject(new Error("fd is not available and could not be downloaded")));
							return;
						}

						const args: string[] = ["--color=never", "--hidden"];

						// fd 在 Git 仓库外通常忽略 .gitignore，因此在仓库外保留 --no-require-git。
						// 仓库内沿用 fd 默认的 Git 规则，让上级 .gitignore 的作用范围止于嵌套仓库边界。
						// 详见 https://github.com/earendil-works/pi/issues/5960
						let insideGitRepo = false;
						for (let current = searchPath; ; ) {
							if (await pathExists(path.join(current, ".git"))) {
								insideGitRepo = true;
								break;
							}
							const parent = path.dirname(current);
							if (parent === current) break;
							current = parent;
						}
						if (!insideGitRepo) args.push("--no-require-git");

						// fd --glob 默认只匹配文件名，启用 --full-path 才匹配完整绝对路径。
						// 在 Windows 上将 'src\**\*.ts' 等模式的路径分隔符 `\` 转成 '/'（#9262）。
						// 在 POSIX 上保留 `\` 的转义作用。
						let effectivePattern = process.platform === "win32" ? pattern.replaceAll("\\", "/") : pattern;
						// fd 的完整路径不会包含 "/./"，因此必须去掉 "./src/*.ts" 等模式开头的 "./"。
						effectivePattern = effectivePattern.replace(/^(?:\.\/)+/, "");
						const isPathPattern = effectivePattern.includes("/");
						// 沿用 fd 的智能大小写规则。全小写模式忽略大小写。
						const ignoreCase = effectivePattern === effectivePattern.toLowerCase();
						// 相对路径模式从搜索目录开始匹配，与 grep 的 glob 一致（#12066）。
						// 'src/*.ts' 能找到 'src/a.ts'，找不到 'pkg/src/b.ts'。
						// '**/src/*.ts' 两者都能找到。绝对路径模式按原样匹配。
						const isRelativePathPattern = isPathPattern && !path.isAbsolute(effectivePattern);
						// Windows 上，10.5.1 之前的 fd 无法匹配 --full-path 通配模式，
						// 而旧版的规避方法在 10.5.1 上失效（sharkdp/fd#2067）。为兼容两者，先用 fd 列举全部条目，
						// 再让 minimatch 对相对搜索目录的路径做匹配。绝对模式则匹配绝对路径。选项与 fd 对齐，包括 `*` 匹配点文件、
						// `+(a|b)` 按字面量匹配以及智能大小写。minimatch 的 'src/**' 还会匹配 'src' 本身，fd 则不会，
						// 因此将末尾的 '/**' 改为 '/**/*'。
						const windowsPathMatcher =
							process.platform === "win32" && isPathPattern
								? new Minimatch(effectivePattern.replace(/\/\*\*$/, "/**/*"), {
										dot: true,
										noext: true,
										nocase: ignoreCase,
									})
								: undefined;
						if (windowsPathMatcher) {
							args.push("--", "", searchPath);
						} else {
							// 多取一项才能区分刚好匹配 N 项与超过 N 项（#7121）。
							args.push("--glob", "--max-results", String(effectiveLimit + 1));
							if (isPathPattern) args.push("--full-path");
							if (isRelativePathPattern) {
								// fd 匹配绝对路径，因此将转义过通配符的搜索目录加到模式前。大小写规则应仅取决于用户模式，不能受搜索目录中的字母影响，所以要显式指定。
								const escapedRoot = searchPath.replace(/\/+$/, "").replace(/[\\*?[\]{}]/g, "\\$&");
								effectivePattern = `${escapedRoot}/${effectivePattern}`;
								if (ignoreCase) args.push("--ignore-case");
							}
							args.push("--", effectivePattern, searchPath);
						}

						// 如果在前面查找 .git 时收到中止信号，调用已被拒绝，但当时还没有可停止的子进程。此时不要再启动 fd。
						if (signal?.aborted) return;
						const child = spawn(fdPath, args, { stdio: ["ignore", "pipe", "pipe"] });
						const rl = createInterface({ input: child.stdout });
						let stderr = "";
						// 在条数上限内，只存到首个超过字节上限的结果。后续结果会被 truncateHead 丢弃，只计数，不存储。
						const storedResults: string[] = [];
						let resultCount = 0;
						// 统计条数上限内全部结果的字节数，每项末尾计入一个换行符。
						let outputBytes = 0;
						let resultLimitReached = false;

						stopChild = () => {
							if (!child.killed) {
								child.kill();
							}
						};

						const cleanup = () => {
							rl.close();
						};

						child.stderr?.on("data", (chunk) => {
							stderr += chunk.toString();
						});

						rl.on("line", (rawLine) => {
							const line = rawLine.replace(/\r$/, "").trim();
							if (!line) return;
							const result = relativizeFindResultPath(line, searchPath);
							if (windowsPathMatcher && !windowsPathMatcher.match(isRelativePathPattern ? result : line)) return;
							if (resultCount === effectiveLimit) {
								resultLimitReached = true;
								// 没有 --max-results 时，即使已达到上限，fd 也会继续列举。
								if (windowsPathMatcher) stopChild?.();
								return;
							}
							resultCount++;
							if (outputBytes - 1 <= DEFAULT_MAX_BYTES) storedResults.push(result);
							outputBytes += Buffer.byteLength(result, "utf-8") + 1;
						});

						child.on("error", (error) => {
							cleanup();
							settle(() => reject(new Error(`Failed to run fd: ${error.message}`)));
						});

						child.on("close", (code) => {
							cleanup();
							if (signal?.aborted) {
								settle(() => reject(new Error("Operation aborted")));
								return;
							}
							if (code !== 0 && resultCount === 0) {
								const errorMsg = stderr.trim() || `fd exited with code ${code}`;
								settle(() => reject(new Error(errorMsg)));
								return;
							}
							if (resultCount === 0) {
								settle(() =>
									resolve({
										content: [{ type: "text", text: "No files found matching pattern" }],
										details: undefined,
									}),
								);
								return;
							}

							// 若还有结果，保留到超出字节上限为止，使 truncateHead 的截断判断与处理完整输出时一致。未储存的部分只影响总数。
							const truncation = {
								...truncateHead(storedResults.join("\n"), { maxLines: Number.MAX_SAFE_INTEGER }),
								totalLines: resultCount,
								totalBytes: outputBytes - 1,
							};
							let resultOutput = truncation.content;
							const details: FindToolDetails = {};
							const notices: string[] = [];
							if (resultLimitReached) {
								notices.push(
									`${effectiveLimit} results limit reached. Use limit=${effectiveLimit * 2} for more, or refine pattern`,
								);
								details.resultLimitReached = effectiveLimit;
							}
							if (truncation.truncated) {
								notices.push(`${formatSize(DEFAULT_MAX_BYTES)} limit reached`);
								details.truncation = truncation;
							}
							if (notices.length > 0) {
								resultOutput += `\n\n[${notices.join(". ")}]`;
							}
							settle(() =>
								resolve({
									content: [{ type: "text", text: resultOutput }],
									details: Object.keys(details).length > 0 ? details : undefined,
								}),
							);
						});
					} catch (e) {
						if (signal?.aborted) {
							settle(() => reject(new Error("Operation aborted")));
							return;
						}
						const error = e instanceof Error ? e : new Error(String(e));
						settle(() => reject(error));
					}
				})();
			});
		},
	};
}
