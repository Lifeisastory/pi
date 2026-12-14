import { readdir as fsReaddir, stat as fsStat } from "node:fs/promises";
import nodePath from "path";
import { type Static, Type } from "typebox";
import { existing, findExisting, localEntry, lookupFailure, pathExists, readCandidates } from "./path-utils.ts";
import { DEFAULT_MAX_BYTES, formatSize, type TruncationResult, truncateHead } from "./truncate.ts";
import type { BuiltInTool } from "./types.ts";

const lsSchema = Type.Object({
	path: Type.Optional(Type.String({ description: "Directory to list (default: current directory)" })),
	limit: Type.Optional(Type.Number({ description: "Maximum number of entries to return (default: 500)" })),
});

export const lsToolSystemPromptContribution = {
	snippet: "List directory contents",
	guidelines: [],
} as const;

export type LsToolInput = Static<typeof lsSchema>;

const DEFAULT_LIMIT = 500;

export interface LsToolDetails {
	truncation?: TruncationResult;
	entryLimitReached?: number;
}

/**
 * ls 工具的可替换操作。可委托远程系统列出目录，例如通过 SSH。
 */
export interface LsOperations {
	/** 检查路径是否存在。 */
	exists: (absolutePath: string) => Promise<boolean> | boolean;
	/** 获取文件或目录状态，找不到时抛错。 */
	stat: (absolutePath: string) => Promise<{ isDirectory: () => boolean }> | { isDirectory: () => boolean };
	/** 读取目录条目。 */
	readdir: (absolutePath: string) => Promise<string[]> | string[];
}

const defaultLsOperations: LsOperations = {
	exists: pathExists,
	stat: fsStat,
	readdir: fsReaddir,
};

export interface LsToolOptions {
	/** 列出目录的自定义操作，默认使用本地文件系统。 */
	operations?: LsOperations;
}

export function createLsTool(
	cwd: string,
	options?: LsToolOptions,
): BuiltInTool<typeof lsSchema, LsToolDetails | undefined> {
	const ops = options?.operations ?? defaultLsOperations;
	return {
		name: "ls",
		label: "ls",
		description: `List directory contents. Returns entries sorted alphabetically, with '/' suffix for directories. Includes dotfiles. Output is truncated to ${DEFAULT_LIMIT} entries or ${DEFAULT_MAX_BYTES / 1024}KB (whichever is hit first).`,
		promptSnippet: lsToolSystemPromptContribution.snippet,
		parameters: lsSchema,
		async execute(
			_toolCallId,
			{ path, limit }: { path?: string; limit?: number },
			signal?: AbortSignal,
			_onUpdate?,
			ctx?,
		) {
			return new Promise((resolve, reject) => {
				if (signal?.aborted) {
					reject(new Error("Operation aborted"));
					return;
				}

				const onAbort = () => reject(new Error("Operation aborted"));
				signal?.addEventListener("abort", onAbort, { once: true });

				(async () => {
					try {
						const lookup = await findExisting(
							readCandidates(path || ".", ctx?.cwd || cwd),
							options?.operations ? existing((candidate) => ops.exists(candidate)) : localEntry,
							signal,
						);
						// 中止监听器已拒绝请求，不再查询。
						if (signal?.aborted) return;
						if (lookup.kind === "failed") {
							reject(lookupFailure(lookup.candidate, lookup.error));
							return;
						}
						const dirPath = lookup.candidate.absolutePath;
						// 限制为 0 会使结果为空并误报 "(empty directory)"，因此最少列出一项。
						const effectiveLimit = Math.max(1, Math.floor(limit ?? DEFAULT_LIMIT));

						// 若前面的查找没有验证路径是否存在，在此补查。
						const checked = lookup.kind === "found" && lookup.answer === "exists";
						if (lookup.kind === "missing" || (!checked && !(await ops.exists(dirPath)))) {
							reject(new Error(`Path not found: ${dirPath}`));
							return;
						}
						if (signal?.aborted) return;

						// 检查路径是否指向目录。
						const stat = await ops.stat(dirPath);
						if (!stat.isDirectory()) {
							reject(new Error(`Not a directory: ${dirPath}`));
							return;
						}

						// 读取目录条目。
						let entries: string[];
						try {
							entries = await ops.readdir(dirPath);
						} catch (e) {
							reject(new Error(`Cannot read directory: ${e instanceof Error ? e.message : String(e)}`));
							return;
						}

						// 按字母排序，忽略大小写。
						entries.sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));

						// 格式化条目并标明目录。
						const results: string[] = [];
						let entryLimitReached = false;
						for (const entry of entries) {
							if (results.length >= effectiveLimit) {
								entryLimitReached = true;
								break;
							}

							const fullPath = nodePath.join(dirPath, entry);
							let suffix = "";
							try {
								const entryStat = await ops.stat(fullPath);
								if (entryStat.isDirectory()) suffix = "/";
							} catch {
								// 跳过无法获取状态的条目。
								continue;
							}
							results.push(entry + suffix);
						}

						signal?.removeEventListener("abort", onAbort);

						if (results.length === 0) {
							resolve({ content: [{ type: "text", text: "(empty directory)" }], details: undefined });
							return;
						}

						const rawOutput = results.join("\n");
						// 按字节数截断。条目数量已有上限，无需再单独限制行数。
						const truncation = truncateHead(rawOutput, { maxLines: Number.MAX_SAFE_INTEGER });
						let output = truncation.content;
						const details: LsToolDetails = {};
						// 对输出截断或条目数超限的情况给出处理建议。
						const notices: string[] = [];
						if (entryLimitReached) {
							notices.push(`${effectiveLimit} entries limit reached. Use limit=${effectiveLimit * 2} for more`);
							details.entryLimitReached = effectiveLimit;
						}
						if (truncation.truncated) {
							notices.push(`${formatSize(DEFAULT_MAX_BYTES)} limit reached`);
							details.truncation = truncation;
						}
						if (notices.length > 0) {
							output += `\n\n[${notices.join(". ")}]`;
						}

						resolve({
							content: [{ type: "text", text: output }],
							details: Object.keys(details).length > 0 ? details : undefined,
						});
					} catch (e) {
						signal?.removeEventListener("abort", onAbort);
						reject(e);
					}
				})();
			});
		},
	};
}
