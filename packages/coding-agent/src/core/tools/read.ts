import type { ImageContent, ModelImageResizeOptions, TextContent } from "@earendil-works/pi-ai";
import { constants } from "fs";
import { access as fsAccess, open as fsOpen, readFile as fsReadFile } from "fs/promises";
import { type Static, Type } from "typebox";
import { TextDecoder } from "util";
import { processImage } from "../../utils/image-process.ts";
import { detectSupportedImageMimeTypeFromFile } from "../../utils/mime.ts";
import { findFile, readCandidates } from "./path-utils.ts";
import { DEFAULT_MAX_BYTES, DEFAULT_MAX_LINES, formatSize, type TruncationResult, truncateHead } from "./truncate.ts";
import type { BuiltInTool } from "./types.ts";

const readSchema = Type.Object({
	path: Type.String({ description: "Path to the file to read (relative or absolute)" }),
	offset: Type.Optional(Type.Number({ description: "Line number to start reading from (1-indexed)" })),
	limit: Type.Optional(Type.Number({ description: "Maximum number of lines to read" })),
});

export const readToolSystemPromptContribution = {
	snippet: "Read file contents",
	guidelines: ["Use read to examine files instead of cat or sed."],
} as const;

export type ReadToolInput = Static<typeof readSchema>;

/**
 * 供程序化调用方使用的结果。文本文件返回文本，图片返回可供 `image()` 使用的图片块。`note` 保存图片附带的文字，
 * 例如尺寸调整提示。省略属性描述，使工具说明中的类型能放在一行。
 */
const readOutputSchema = Type.Union([
	Type.String(),
	Type.Object({ type: Type.Literal("image"), data: Type.String(), mimeType: Type.String(), note: Type.String() }),
]);

export type ReadToolOutput = Static<typeof readOutputSchema>;

export interface ReadToolDetails {
	truncation?: TruncationResult;
	/**
	 * 读取图片时，若当时选中的模型不支持图片输入，则记录其 ID。只向用户显示此信息。pi-ai 会按每次请求的模型生成占位符，
	 * 因此切换模型后存储的结果仍然有效。
	 */
	imageUnsupportedByModel?: string;
}

/**
 * read 工具的可替换操作。覆盖这些操作可委托远程系统读取文件，例如通过 SSH。
 */
export interface ReadOperations {
	/** 读取文件并以 Buffer 返回内容。 */
	readFile: (absolutePath: string) => Promise<Buffer>;
	/**
	 * 检查文件是否可读，不可读时抛错。路径不存在时错误的 `code` 必须为 `ENOENT`，
	 * 只有此时工具才会尝试 Unicode 空格、macOS 截图文件名等其他拼写。
	 */
	access: (absolutePath: string) => Promise<void>;
	/** 检测图片 MIME 类型，非图片返回 null 或 undefined。 */
	detectImageMimeType?: (absolutePath: string) => Promise<string | null | undefined>;
	/**
	 * 分块读取文件内容。若提供此操作，文本文件会按流读取，内存只保留待显示的行。否则由 readFile 加载整个文件。
	 * 收到中止信号时应停止读取，read 工具也会停止消费该流。
	 */
	createReadStream?: (absolutePath: string, options: { signal?: AbortSignal }) => AsyncIterable<Uint8Array>;
}

const defaultReadOperations: ReadOperations = {
	readFile: (path) => fsReadFile(path),
	createReadStream: readLocalFileChunks,
	access: (path) => fsAccess(path, constants.R_OK),
	detectImageMimeType: detectSupportedImageMimeTypeFromFile,
};

/**
 * 按 fs.readFile 的语义流式读取本地文件。普通文件只读到打开时的大小，避免计入后来追加的文字，
 * 也保证持续增长的文件能够读完。报告大小为 0 的文件（如 /proc 文件）和其他类型的文件读到 EOF。
 * read 工具收到中止信号后退出消费循环，随即关闭流。
 */
async function* readLocalFileChunks(path: string): AsyncIterable<Uint8Array> {
	const handle = await fsOpen(path, "r");
	try {
		const stats = await handle.stat();
		const end = stats.isFile() && stats.size > 0 ? stats.size - 1 : undefined;
		// 不直接给流传入信号。如果在挂载迭代器之前中止，流会发出无人处理的 'error' 事件，导致进程崩溃（#11956）。
		yield* handle.createReadStream({ end, autoClose: false });
	} finally {
		await handle.close();
	}
}

export interface ReadToolOptions {
	/** 是否自动调整图片大小，默认为 true。 */
	autoResizeImages?: boolean;
	/** 执行上下文缺少模型元数据时使用的默认缩放配置。 */
	resizeOptions?: ModelImageResizeOptions;
	/** 自定义文件读取操作，默认使用本地文件系统。 */
	operations?: ReadOperations;
}

/** 图片块及其附注。文本文件和处理失败的图片则返回文本。 */
function toReadOutput(content: (TextContent | ImageContent)[]): ReadToolOutput {
	const text = content.find((block) => block.type === "text")?.text ?? "";
	const image = content.find((block) => block.type === "image");
	return image ? { type: "image", data: image.data, mimeType: image.mimeType, note: text } : text;
}

/** 本次读取要显示的行及文件总行数。计数规则与 `text.split("\n")` 一致。 */
interface SelectedLines {
	totalFileLines: number;
	truncation: TruncationResult;
	/** 所选首行的字节数，用于提示首行本身就超过字节上限的情况。 */
	firstLineBytes: number;
}

/**
 * 判断指定范围是否支持流式读取。小数、负数 limit 等特殊值仍通过整文件数组切片处理。例如 limit 为 -1 表示排除最后一行。
 */
function isStreamableRange(offset: number | undefined, limit: number | undefined): boolean {
	return (
		(offset === undefined || Number.isInteger(offset)) &&
		(limit === undefined || (Number.isInteger(limit) && limit >= 0))
	);
}

/** 从内存中的完整文件选择行，适用于未实现 createReadStream 的后端或特殊的行范围。 */
function selectLinesFromBuffer(buffer: Buffer, startLine: number, limit: number | undefined): SelectedLines {
	const allLines = buffer.toString("utf-8").split("\n");
	const endLine = limit === undefined ? undefined : Math.min(startLine + limit, allLines.length);
	const truncation = truncateHead(allLines.slice(startLine, endLine).join("\n"));
	const firstLineBytes = truncation.firstLineExceedsLimit ? Buffer.byteLength(allLines[startLine], "utf-8") : 0;
	return { totalFileLines: allLines.length, truncation, firstLineBytes };
}

/**
 * 从分块读取的文件中选择行。只存储 truncateHead 能显示的行，其余行只计数，避免内存随文件增长。收到中止信号时停止读取。
 */
async function selectLinesFromStream(
	chunks: AsyncIterable<Uint8Array>,
	startLine: number,
	limit: number | undefined,
	signal: AbortSignal | undefined,
): Promise<SelectedLines> {
	const endLine = limit === undefined ? Number.POSITIVE_INFINITY : startLine + limit;
	// UTF-8 解码保留字节顺序标记，遇到无效序列也不中止，与 Buffer.toString("utf-8") 一致。
	const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
	const storedLines: string[] = [];
	let storedBytes = 0;
	let storedPastCaps = false;
	let line = 0;
	let selectedLines = 0;
	let selectedBytes = 0;
	let firstLineBytes = 0;
	let lastLineEmpty = true;
	// 正在读取的选中行的大小，以及尚需保留时的文本。
	let pieces: string[] | undefined = [];
	let lineBytes = 0;
	let lineHasText = false;

	const appendToLine = (text: string, start: number, end: number) => {
		lineHasText = true;
		if (!pieces) return;
		const piece = text.slice(start, end);
		// 超过字节上限的行一定不会显示。首行超限时也只统计大小，避免把 1 GB 的单行完整存入内存。
		if (lineBytes <= DEFAULT_MAX_BYTES) pieces.push(piece);
		lineBytes += Buffer.byteLength(piece, "utf-8");
	};
	const finishLine = () => {
		if (pieces) {
			if (selectedLines === 0) firstLineBytes = lineBytes;
			// 超过上限后再多保留一行。truncateHead 会忽略末尾空行，需要下一行来判断截断，才能与处理完整文本时的结果一致。
			if (storedLines.length > DEFAULT_MAX_LINES || storedBytes > DEFAULT_MAX_BYTES) storedPastCaps = true;
			const text = pieces.join("");
			storedBytes += Buffer.byteLength(text, "utf-8") + (storedLines.length > 0 ? 1 : 0);
			storedLines.push(text);
		}
		selectedLines++;
		lastLineEmpty = !lineHasText;
		pieces = storedPastCaps ? undefined : [];
		lineBytes = 0;
		lineHasText = false;
	};
	const select = (text: string) => {
		let position = 0;
		// 当前片段中所选文本的起始位置。按各行连接后的整体大小计量。
		let selectionStart = -1;
		while (true) {
			const selected = line >= startLine && line < endLine;
			if (selected && selectionStart === -1) selectionStart = position;
			const newline = text.indexOf("\n", position);
			const end = newline === -1 ? text.length : newline;
			if (selected && end > position) appendToLine(text, position, end);
			if (newline === -1) break;
			if (selected) {
				finishLine();
				if (line + 1 === endLine) {
					selectedBytes += Buffer.byteLength(text.slice(selectionStart, newline), "utf-8");
					selectionStart = -1;
				}
			}
			line++;
			position = newline + 1;
		}
		if (selectionStart !== -1) selectedBytes += Buffer.byteLength(text.slice(selectionStart), "utf-8");
	};

	for await (const chunk of chunks) {
		// 退出循环时关闭流。
		if (signal?.aborted) throw new Error("Operation aborted");
		select(decoder.decode(chunk, { stream: true }));
	}
	select(decoder.decode());
	if (line >= startLine && line < endLine) finishLine();
	const truncation: TruncationResult = {
		...truncateHead(storedLines.join("\n")),
		// 按 truncateHead 的规则统计所选行拼接后的行数和字节数，忽略末尾的空行。
		totalLines: selectedBytes === 0 ? 0 : selectedLines - (lastLineEmpty ? 1 : 0),
		totalBytes: selectedBytes,
	};
	return { totalFileLines: line + 1, truncation, firstLineBytes };
}

/** 识别文件类型后分别处理图片与文本。文本按请求的行范围读取，并在返回时应用输出限制。 */
export function createReadTool(
	cwd: string,
	options?: ReadToolOptions,
): BuiltInTool<typeof readSchema, ReadToolDetails | undefined> {
	const autoResizeImages = options?.autoResizeImages ?? true;
	const fallbackResizeOptions = options?.resizeOptions;
	const ops = options?.operations ?? defaultReadOperations;
	return {
		name: "read",
		label: "read",
		description: `Read the contents of a file. Supports text files and images (jpg, png, gif, webp, bmp). Images are sent as attachments. For text files, output is truncated to ${DEFAULT_MAX_LINES} lines or ${DEFAULT_MAX_BYTES / 1024}KB (whichever is hit first). Use offset/limit for large files. When you need the full file, continue with offset until complete.`,
		promptSnippet: readToolSystemPromptContribution.snippet,
		promptGuidelines: [...readToolSystemPromptContribution.guidelines],
		parameters: readSchema,
		outputSchema: readOutputSchema,
		constrainedSampling: { type: "json_schema", strict: "prefer" },
		async execute(
			_toolCallId,
			{ path, offset, limit }: { path: string; offset?: number; limit?: number },
			signal?: AbortSignal,
			_onUpdate?,
			ctx?,
		) {
			return new Promise<{ content: (TextContent | ImageContent)[]; details: ReadToolDetails | undefined }>(
				(resolve, reject) => {
					if (signal?.aborted) {
						reject(new Error("Operation aborted"));
						return;
					}
					let aborted = false;
					const onAbort = () => {
						aborted = true;
						reject(new Error("Operation aborted"));
					};
					signal?.addEventListener("abort", onAbort, { once: true });

					(async () => {
						try {
							// 定位文件并检查是否存在且可读。
							const lookup = await findFile(
								readCandidates(path, ctx?.cwd || cwd),
								(candidate) => ops.access(candidate),
								options?.operations ? "custom" : "local",
								signal,
							);
							if (aborted) return;
							if (lookup.kind === "failed") throw lookup.error;
							const absolutePath = lookup.candidate.absolutePath;
							const mimeType = ops.detectImageMimeType ? await ops.detectImageMimeType(absolutePath) : undefined;
							let content: (TextContent | ImageContent)[];
							let details: ReadToolDetails | undefined;
							if (mimeType) {
								// 以二进制形式读取图片。
								const buffer = await ops.readFile(absolutePath);
								const processed = await processImage(buffer, mimeType, {
									autoResizeImages,
									resizeOptions: ctx?.model?.inputLimits?.images?.resize ?? fallbackResizeOptions,
								});
								if (!processed.ok) {
									const textNote = `Read image file [${mimeType}]\n${processed.message}`;
									content = [{ type: "text", text: textNote }];
								} else {
									let textNote = `Read image file [${processed.mimeType}]`;
									if (processed.hints.length > 0) textNote += `\n${processed.hints.join("\n")}`;
									content = [
										{ type: "text", text: textNote },
										{ type: "image", data: processed.data, mimeType: processed.mimeType },
									];
									if (ctx?.model && !ctx.model.input.includes("image")) {
										details = { imageUnsupportedByModel: ctx.model.id };
									}
								}
							} else {
								// 读取文本。将从 1 开始的输入 offset 转成从 0 开始的行下标。
								const startLine = offset ? Math.max(0, offset - 1) : 0;
								const startLineDisplay = startLine + 1;
								const { totalFileLines, truncation, firstLineBytes } =
									ops.createReadStream && isStreamableRange(offset, limit)
										? await selectLinesFromStream(
												ops.createReadStream(absolutePath, { signal }),
												startLine,
												limit,
												signal,
											)
										: selectLinesFromBuffer(await ops.readFile(absolutePath), startLine, limit);
								if (aborted) return;
								// 检查 offset 是否越界。
								if (startLine >= totalFileLines) {
									throw new Error(`Offset ${offset} is beyond end of file (${totalFileLines} lines total)`);
								}
								// 先应用用户指定的 limit，再执行截断。
								const userLimitedLines =
									limit === undefined ? undefined : Math.min(startLine + limit, totalFileLines) - startLine;
								let outputText: string;
								if (truncation.firstLineExceedsLimit) {
									// 首行本身已超过字节上限，提示模型改用 Bash 读取。
									const firstLineSize = formatSize(firstLineBytes);
									outputText = `[Line ${startLineDisplay} is ${firstLineSize}, exceeds ${formatSize(DEFAULT_MAX_BYTES)} limit. Use bash: sed -n '${startLineDisplay}p' ${lookup.candidate.spelling} | head -c ${DEFAULT_MAX_BYTES}]`;
									details = { truncation };
								} else if (truncation.truncated) {
									// 输出已截断，提供继续读取的具体方法。
									const endLineDisplay = startLineDisplay + truncation.outputLines - 1;
									const nextOffset = endLineDisplay + 1;
									outputText = truncation.content;
									if (truncation.truncatedBy === "lines") {
										outputText += `\n\n[Showing lines ${startLineDisplay}-${endLineDisplay} of ${totalFileLines}. Use offset=${nextOffset} to continue.]`;
									} else {
										outputText += `\n\n[Showing lines ${startLineDisplay}-${endLineDisplay} of ${totalFileLines} (${formatSize(DEFAULT_MAX_BYTES)} limit). Use offset=${nextOffset} to continue.]`;
									}
									details = { truncation };
								} else if (userLimitedLines !== undefined && startLine + userLimitedLines < totalFileLines) {
									// 达到用户指定的 limit，文件中仍有后续内容。
									const remaining = totalFileLines - (startLine + userLimitedLines);
									const nextOffset = startLine + userLimitedLines + 1;
									outputText = `${truncation.content}\n\n[${remaining} more lines in file. Use offset=${nextOffset} to continue.]`;
								} else {
									// 未发生截断，用户指定的读取范围也已覆盖文件末尾。
									outputText = truncation.content;
								}
								content = [{ type: "text", text: outputText }];
							}

							if (aborted) return;
							signal?.removeEventListener("abort", onAbort);
							resolve({ content, details });
						} catch (error) {
							signal?.removeEventListener("abort", onAbort);
							if (!aborted) reject(error);
						}
					})();
				},
			).then((result) => ({ ...result, structuredContent: toReadOutput(result.content) }));
		},
	};
}
