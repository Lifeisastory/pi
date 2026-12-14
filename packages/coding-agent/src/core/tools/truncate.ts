/**
 * 工具输出共用的截断逻辑。行数和字节数两项限制中，先达到哪一项就按哪一项截断。默认上限为 2000 行、50 KiB。
 * 除截取 Bash 输出尾部时的特殊情况外，只返回完整行。
 */

export const DEFAULT_MAX_LINES = 2000;
export const DEFAULT_MAX_BYTES = 50 * 1024; // 50 KiB
export const GREP_MAX_LINE_LENGTH = 500; // grep 每个匹配行的字符数上限。

export interface TruncationResult {
	/** 截断后的内容。 */
	content: string;
	/** 是否发生截断。 */
	truncated: boolean;
	/** 触发截断的限制，取值为 "lines" 或 "bytes"。未截断时为 null。 */
	truncatedBy: "lines" | "bytes" | null;
	/** 原始内容的总行数。 */
	totalLines: number;
	/** 原始内容的总字节数。 */
	totalBytes: number;
	/** 截断结果中的完整行数。 */
	outputLines: number;
	/** 截断结果的字节数。 */
	outputBytes: number;
	/** 首个输出行是否只保留了一部分。仅在截取尾部时出现，通常是末尾有超长行，且其后至多只有空行。 */
	lastLinePartial: boolean;
	/** 截取开头时首行是否已超过字节上限。 */
	firstLineExceedsLimit: boolean;
	/** 实际应用的行数上限。 */
	maxLines: number;
	/** 实际应用的字节数上限。 */
	maxBytes: number;
}

export interface TruncationOptions {
	/** 行数上限，默认为 2000。 */
	maxLines?: number;
	/** 字节数上限，默认为 50 KiB。 */
	maxBytes?: number;
}

function splitLinesForCounting(content: string): string[] {
	if (content.length === 0) {
		return [];
	}
	const lines = content.split("\n");
	if (content.endsWith("\n")) {
		lines.pop();
	}
	return lines;
}

function isBlankLine(line: string): boolean {
	return line.trim().length === 0;
}

/**
 * 将字节数格式化为便于阅读的大小。
 */
export function formatSize(bytes: number): string {
	if (bytes < 1024) {
		return `${bytes}B`;
	} else if (bytes < 1024 * 1024) {
		return `${(bytes / 1024).toFixed(1)}KB`;
	} else {
		return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
	}
}

/**
 * 保留开头在行数和字节上限内的内容，适合从头读取文件。
 *
 * 只返回完整行。若首行本身就超过字节上限，则返回空内容并设置 firstLineExceedsLimit=true。
 */
export function truncateHead(content: string, options: TruncationOptions = {}): TruncationResult {
	const maxLines = options.maxLines ?? DEFAULT_MAX_LINES;
	const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;

	const totalBytes = Buffer.byteLength(content, "utf-8");
	const lines = splitLinesForCounting(content);
	const totalLines = lines.length;

	// 检查是否无需截断。
	if (totalLines <= maxLines && totalBytes <= maxBytes) {
		return {
			content,
			truncated: false,
			truncatedBy: null,
			totalLines,
			totalBytes,
			outputLines: totalLines,
			outputBytes: totalBytes,
			lastLinePartial: false,
			firstLineExceedsLimit: false,
			maxLines,
			maxBytes,
		};
	}

	// 检查首行本身是否超过字节上限。
	const firstLineBytes = Buffer.byteLength(lines[0], "utf-8");
	if (firstLineBytes > maxBytes) {
		return {
			content: "",
			truncated: true,
			truncatedBy: "bytes",
			totalLines,
			totalBytes,
			outputLines: 0,
			outputBytes: 0,
			lastLinePartial: false,
			firstLineExceedsLimit: true,
			maxLines,
			maxBytes,
		};
	}

	// 收集未超限的完整行。
	const outputLinesArr: string[] = [];
	let outputBytesCount = 0;
	let truncatedBy: "lines" | "bytes" = "lines";

	for (let i = 0; i < lines.length && i < maxLines; i++) {
		const line = lines[i];
		const lineBytes = Buffer.byteLength(line, "utf-8") + (i > 0 ? 1 : 0); // 换行符占 1 字节。

		if (outputBytesCount + lineBytes > maxBytes) {
			truncatedBy = "bytes";
			break;
		}

		outputLinesArr.push(line);
		outputBytesCount += lineBytes;
	}

	// 因行数限制退出。
	if (outputLinesArr.length >= maxLines && outputBytesCount <= maxBytes) {
		truncatedBy = "lines";
	}

	const outputContent = outputLinesArr.join("\n");
	const finalOutputBytes = Buffer.byteLength(outputContent, "utf-8");

	return {
		content: outputContent,
		truncated: true,
		truncatedBy,
		totalLines,
		totalBytes,
		outputLines: outputLinesArr.length,
		outputBytes: finalOutputBytes,
		lastLinePartial: false,
		firstLineExceedsLimit: false,
		maxLines,
		maxBytes,
	};
}

/**
 * 保留末尾在行数和字节上限内的内容，适合查看 Bash 输出末尾的错误或最终结果。
 *
 * 若原文最后一行超过字节上限，返回内容的首行可能只保留了后半段。
 */
export function truncateTail(content: string, options: TruncationOptions = {}): TruncationResult {
	const maxLines = options.maxLines ?? DEFAULT_MAX_LINES;
	const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;

	const totalBytes = Buffer.byteLength(content, "utf-8");
	const lines = splitLinesForCounting(content);
	const totalLines = lines.length;

	// 检查是否无需截断。
	if (totalLines <= maxLines && totalBytes <= maxBytes) {
		return {
			content,
			truncated: false,
			truncatedBy: null,
			totalLines,
			totalBytes,
			outputLines: totalLines,
			outputBytes: totalBytes,
			lastLinePartial: false,
			firstLineExceedsLimit: false,
			maxLines,
			maxBytes,
		};
	}

	// 从末尾向前扫描。
	const outputLinesArr: string[] = [];
	let outputBytesCount = 0;
	let truncatedBy: "lines" | "bytes" = "lines";
	let lastLinePartial = false;

	for (let i = lines.length - 1; i >= 0 && outputLinesArr.length < maxLines; i--) {
		const line = lines[i];
		const lineBytes = Buffer.byteLength(line, "utf-8") + (outputLinesArr.length > 0 ? 1 : 0); // 换行符占 1 字节。

		if (outputBytesCount + lineBytes > maxBytes) {
			truncatedBy = "bytes";
			// 若这行超长且后面只有空行或没有内容，保留它的末尾片段，避免输出只剩空行。
			const remainingBytes = maxBytes - outputBytesCount - (outputLinesArr.length > 0 ? 1 : 0);
			if (
				outputLinesArr.length === 0 ||
				(!isBlankLine(line) && outputLinesArr.every(isBlankLine) && remainingBytes > 0)
			) {
				const truncatedLine = truncateStringToBytesFromEnd(line, remainingBytes);
				outputLinesArr.unshift(truncatedLine);
				outputBytesCount +=
					lineBytes - Buffer.byteLength(line, "utf-8") + Buffer.byteLength(truncatedLine, "utf-8");
				lastLinePartial = true;
			}
			break;
		}

		outputLinesArr.unshift(line);
		outputBytesCount += lineBytes;
	}

	// 因行数限制退出。
	if (outputLinesArr.length >= maxLines && outputBytesCount <= maxBytes) {
		truncatedBy = "lines";
	}

	const outputContent = outputLinesArr.join("\n");
	const finalOutputBytes = Buffer.byteLength(outputContent, "utf-8");

	return {
		content: outputContent,
		truncated: true,
		truncatedBy,
		totalLines,
		totalBytes,
		outputLines: outputLinesArr.length,
		outputBytes: finalOutputBytes,
		lastLinePartial,
		firstLineExceedsLimit: false,
		maxLines,
		maxBytes,
	};
}

/**
 * 按字节上限截取字符串尾部，正确处理 UTF-8 多字节字符。
 */
function truncateStringToBytesFromEnd(str: string, maxBytes: number): string {
	const buf = Buffer.from(str, "utf-8");
	if (buf.length <= maxBytes) {
		return str;
	}

	// 从末尾向前移动 maxBytes 个字节。
	let start = buf.length - maxBytes;

	// 找到合法的 UTF-8 字符起始边界。
	while (start < buf.length && (buf[start] & 0xc0) === 0x80) {
		start++;
	}

	return buf.slice(start).toString("utf-8");
}

/**
 * 按字符数上限截断单行并附加 [truncated] 标记，用于 grep 匹配行。
 */
export function truncateLine(
	line: string,
	maxChars: number = GREP_MAX_LINE_LENGTH,
): { text: string; wasTruncated: boolean } {
	if (line.length <= maxChars) {
		return { text: line, wasTruncated: false };
	}
	return { text: `${sliceHead(line, maxChars)}... [truncated]`, wasTruncated: true };
}

/** 最多保留 `text` 开头的 `maxUnits` 个 UTF-16 码元，不拆分代理对。 */
export function sliceHead(text: string, maxUnits: number): string {
	const end = Math.max(0, maxUnits);
	// 切分点前若只剩高代理项，会产生无效的 UTF-16 序列，因此整个字符都不保留。
	return isHighSurrogate(text.charCodeAt(end - 1)) && isLowSurrogate(text.charCodeAt(end))
		? text.slice(0, end - 1)
		: text.slice(0, end);
}

/** 最多保留 `text` 末尾的 `maxUnits` 个 UTF-16 码元，不拆分代理对。 */
export function sliceTail(text: string, maxUnits: number): string {
	if (maxUnits <= 0) return "";
	const start = Math.max(0, text.length - maxUnits);
	return isLowSurrogate(text.charCodeAt(start)) && isHighSurrogate(text.charCodeAt(start - 1))
		? text.slice(start + 1)
		: text.slice(start);
}

function isHighSurrogate(code: number): boolean {
	return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
	return code >= 0xdc00 && code <= 0xdfff;
}
