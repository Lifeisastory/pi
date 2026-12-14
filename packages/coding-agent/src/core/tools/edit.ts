import { constants } from "fs";
import { access as fsAccess, readFile as fsReadFile, writeFile as fsWriteFile } from "fs/promises";
import { type Static, Type } from "typebox";
import { splitBom } from "../../utils/text.ts";
import {
	accessErrorText,
	applyEditsToNormalizedContent,
	applyReplacementsToOriginal,
	type Edit,
	generateEditDiff,
	normalizeToLF,
} from "./edit-diff.ts";
import { withFileMutationQueues } from "./file-mutation-queue.ts";
import { findFile, readCandidates } from "./path-utils.ts";
import type { BuiltInTool } from "./types.ts";

const replaceEditSchema = Type.Object(
	{
		oldText: Type.String({
			description:
				"Exact text for one targeted replacement. It must be unique in the original file and must not overlap with any other edits[].oldText in the same call.",
		}),
		newText: Type.String({ description: "Replacement text for this targeted edit." }),
	},
	{},
);

const editSchema = Type.Object(
	{
		path: Type.String({ description: "Path to the file to edit (relative or absolute)" }),
		edits: Type.Array(replaceEditSchema, {
			description:
				"One or more targeted replacements. Each edit is matched against the original file, not incrementally. Do not include overlapping or nested edits. If two changes touch the same block or nearby lines, merge them into one edit instead.",
		}),
	},
	{},
);

export const editToolSystemPromptContribution = {
	snippet: "Make precise file edits with exact text replacement, including multiple disjoint edits in one call",
	guidelines: [
		"Use edit for targeted changes. Batch changes to one file in a single call.",
		"Each edits[].oldText must exactly and uniquely match the original file. Keep matches short and non-overlapping; merge nearby changes without including large unchanged regions.",
	],
} as const;

export type EditToolInput = Static<typeof editSchema>;
type LegacyEditToolInput = EditToolInput & {
	oldText?: unknown;
	newText?: unknown;
};

type SingleEditInput = { oldText: string; newText: string };

function isSingleEditInput(value: unknown): value is SingleEditInput {
	if (!value || typeof value !== "object" || Array.isArray(value)) {
		return false;
	}

	const edit = value as Record<string, unknown>;
	return typeof edit.oldText === "string" && typeof edit.newText === "string";
}

export interface EditToolDetails {
	/** 供界面显示的编辑差异。 */
	diff: string;
	/** 本次编辑生成的标准统一差异补丁。 */
	patch: string;
	/** 新文件中首处改动的行号，用于编辑器跳转。 */
	firstChangedLine?: number;
}

/**
 * 编辑工具的可替换操作。覆盖这些操作可将文件编辑委托给远程系统，例如通过 SSH。
 */
export interface EditOperations {
	/** 读取文件并以 Buffer 返回内容。 */
	readFile: (absolutePath: string) => Promise<Buffer>;
	/** 将内容写入文件。 */
	writeFile: (absolutePath: string, content: string) => Promise<void>;
	/**
	 * 检查文件是否可读写，不满足时抛错。路径不存在时错误的 `code` 必须是 `ENOENT`，
	 * 只有此时工具才会尝试 Unicode 空格、macOS 截图文件名等其他拼写。
	 */
	access: (absolutePath: string) => Promise<void>;
}

const defaultEditOperations: EditOperations = {
	readFile: (path) => fsReadFile(path),
	writeFile: (path, content) => fsWriteFile(path, content, "utf-8"),
	access: (path) => fsAccess(path, constants.R_OK | constants.W_OK),
};

export interface EditToolOptions {
	/** 自定义文件编辑操作，默认使用本地文件系统。 */
	operations?: EditOperations;
}

function prepareEditArguments(input: unknown): EditToolInput {
	if (!input || typeof input !== "object") {
		return input as EditToolInput;
	}

	const args = input as Record<string, unknown>;

	// 部分模型（如 Opus 4.6、GLM-5.1）将 edits 作为 JSON 字符串发送。
	// 另一些模型在只有一项编辑时会直接发送对象，需统一转成数组。
	if (typeof args.edits === "string") {
		try {
			const parsed = JSON.parse(args.edits);
			if (Array.isArray(parsed)) {
				args.edits = parsed;
			} else if (isSingleEditInput(parsed)) {
				args.edits = [parsed];
			}
		} catch {}
	} else if (isSingleEditInput(args.edits)) {
		args.edits = [args.edits];
	}

	const legacy = args as LegacyEditToolInput;
	if (typeof legacy.oldText !== "string" || typeof legacy.newText !== "string") {
		return args as EditToolInput;
	}

	const edits = Array.isArray(legacy.edits) ? [...legacy.edits] : [];
	edits.push({ oldText: legacy.oldText, newText: legacy.newText });
	const { oldText: _oldText, newText: _newText, ...rest } = legacy;
	return { ...rest, edits } as EditToolInput;
}

function validateEditInput(input: EditToolInput): { path: string; edits: Edit[] } {
	if (!Array.isArray(input.edits) || input.edits.length === 0) {
		throw new Error("Edit tool input is invalid. edits must contain at least one replacement.");
	}
	return { path: input.path, edits: input.edits };
}

/** 在同一文件的修改队列内完成定位、读取、匹配和写回。所有替换都验证通过后才写文件。 */
export function createEditTool(
	cwd: string,
	options?: EditToolOptions,
): BuiltInTool<typeof editSchema, EditToolDetails> {
	const ops = options?.operations ?? defaultEditOperations;
	return {
		name: "edit",
		label: "edit",
		description:
			"Edit a single file using exact text replacement. Every edits[].oldText must match a unique, non-overlapping region of the original file. If two changes affect the same block or nearby lines, merge them into one edit instead of emitting overlapping edits. Do not include large unchanged regions just to connect distant changes.",
		promptSnippet: editToolSystemPromptContribution.snippet,
		promptGuidelines: [...editToolSystemPromptContribution.guidelines],
		parameters: editSchema,
		constrainedSampling: { type: "json_schema", strict: "prefer" },
		prepareArguments: prepareEditArguments,
		async execute(_toolCallId, input: EditToolInput, signal?: AbortSignal, _onUpdate?, ctx?) {
			const { path, edits } = validateEditInput(input);
			const candidates = readCandidates(path, ctx?.cwd || cwd);

			// 按请求顺序在所有候选路径上排队，并在队列内查找文件，确保同一文件的编辑和后续写入不颠倒顺序，也不阻塞无关文件。
			return withFileMutationQueues(
				candidates.map((candidate) => candidate.absolutePath),
				async () => {
					// 不要在中止事件监听器中直接拒绝 Promise，否则进行中的文件操作尚未结束就会释放写入队列。
					// 改在每次 await 后检查 signal.aborted，确保当前操作结束后才释放队列。
					const throwIfAborted = (): void => {
						if (signal?.aborted) throw new Error("Operation aborted");
					};

					throwIfAborted();

					// 定位文件并检查是否存在且可写。消息和补丁使用实际找到的路径拼写。
					const lookup = await findFile(
						candidates,
						(candidate) => ops.access(candidate),
						options?.operations ? "custom" : "local",
						signal,
					);
					throwIfAborted();
					const { spelling: shown, absolutePath } = lookup.candidate;
					if (lookup.kind === "failed")
						throw new Error(`Could not edit file: ${shown}. ${accessErrorText(lookup.error)}.`);

					// 读取文件。
					const buffer = await ops.readFile(absolutePath);
					const rawContent = buffer.toString("utf-8");
					throwIfAborted();

					// 匹配前去掉 BOM，模型给出的 oldText 不会包含不可见的 BOM。
					const { bom, text: content } = splitBom(rawContent);
					const normalizedContent = normalizeToLF(content);
					const { baseContent, newContent, replacements } = applyEditsToNormalizedContent(
						normalizedContent,
						edits,
						shown,
					);
					// 先计算差异再写入，避免文件已修改后差异计算才失败。
					const editDiff = generateEditDiff(shown, baseContent, newContent, replacements);
					throwIfAborted();

					// 将改动拼回原文，保留未改动行的换行符。原文不含 CR 时已是规范化文本，可直接使用替换结果。
					const finalContent =
						bom +
						(content === normalizedContent ? newContent : applyReplacementsToOriginal(content, replacements));
					await ops.writeFile(absolutePath, finalContent);
					throwIfAborted();

					return {
						content: [
							{
								type: "text",
								text: `Successfully replaced ${edits.length} block(s) in ${shown}.`,
							},
						],
						details: editDiff,
					};
				},
			);
		},
	};
}
