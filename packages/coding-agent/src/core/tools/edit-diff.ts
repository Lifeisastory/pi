/**
 * edit 等工具共用的差异计算逻辑。
 */

import * as Diff from "diff";
import { constants } from "fs";
import { access, readFile } from "fs/promises";
import { splitBom } from "../../utils/text.ts";
import { findFile, readCandidates } from "./path-utils.ts";

export function normalizeToLF(text: string): string {
	return text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

/**
 * 将 `normalizeToLF(originalContent)` 中匹配到的替换应用到 `originalContent` 原文。
 * 替换范围外的字节和换行符保持原样。新增文本沿用替换起始行的换行符。
 * 将结果统一为 LF 后，应与直接替换规范化文本得到的结果一致。
 */
export function applyReplacementsToOriginal(originalContent: string, replacements: TextReplacement[]): string {
	// 规范化时只有 CRLF 会改变长度。第 n 个 CRLF 的 LF 在原文偏移 p 处，对应规范化文本的 p - n。
	// 给规范化偏移加上此前的 CRLF 数即可还原原始偏移。覆盖该 LF 的区间也应覆盖完整的 CRLF。
	let crlfBefore = 0;
	let nextCrlf = originalContent.indexOf("\r\n");
	const toOriginal = (offset: number): number => {
		while (nextCrlf !== -1 && nextCrlf - crlfBefore < offset) {
			crlfBefore++;
			nextCrlf = originalContent.indexOf("\r\n", nextCrlf + 2);
		}
		return offset + crlfBefore;
	};

	const parts: string[] = [];
	let endsWithCr = false;
	const push = (part: string): void => {
		if (part.length === 0) return;
		// 拼接处前一个 CR 和后一个 LF 会合成一个换行符。例如保留的单独 CR 遇到以 LF 开头的插入文本，
		// 或删除区间后两端刚好相接。补一个 LF 使前面的 CR 单独构成 CRLF，确保落盘结果与差异预览中的换行数一致。
		if (endsWithCr && part[0] === "\n") parts.push("\n");
		parts.push(part);
		endsWithCr = part[part.length - 1] === "\r";
	};
	let position = 0;
	for (const replacement of replacements) {
		const start = toOriginal(replacement.matchIndex);
		push(originalContent.slice(position, start));
		const ending = getLineEndingAt(originalContent, start);
		push(ending === "\n" ? replacement.newText : replacement.newText.replaceAll("\n", ending));
		position = toOriginal(replacement.matchIndex + replacement.matchLength);
	}
	push(originalContent.slice(position));
	return parts.join("");
}

/**
 * 取 `offset` 所在行的 LF 或 CRLF。末行没有换行符时沿用上一行。只有整个文件都不含 LF 时，
 * 单独的 CR 才视为经典 Mac 换行符，否则更可能是行内控制字符。
 */
function getLineEndingAt(content: string, offset: number): "\r\n" | "\n" | "\r" {
	let lineFeed = content.indexOf("\n", offset);
	if (lineFeed === -1) lineFeed = content.lastIndexOf("\n", offset);
	if (lineFeed === -1) return content.includes("\r") ? "\r" : "\n";
	return content[lineFeed - 1] === "\r" ? "\r\n" : "\n";
}

/**
 * 为模糊匹配依次规范化文本。
 * - 去除各行末尾的空白。
 * - 将弯引号转换为对应的 ASCII 引号。
 * - 将 Unicode 破折号和连字符统一为 ASCII 连字符。
 * - 将特殊 Unicode 空格转换为普通空格。
 */
export function normalizeForFuzzyMatch(text: string): string {
	return (
		text
			.normalize("NFKC")
			// 逐行去掉行尾空白。
			.split("\n")
			.map((line) => line.trimEnd())
			.join("\n")
			// 弯单引号转为 '。
			.replace(/[\u2018\u2019\u201A\u201B]/g, "'")
			// 弯双引号转为 "。
			.replace(/[\u201C\u201D\u201E\u201F]/g, '"')
			// 各类破折号和连字符统一为 -，包括 U+2010 连字符、U+2011 不换行连字符、U+2012 数字横线、
			// U+2013 短破折号、U+2014 长破折号、U+2015 水平线和 U+2212 减号。
			.replace(/[\u2010\u2011\u2012\u2013\u2014\u2015\u2212]/g, "-")
			// 特殊空格统一为普通空格，包括 U+00A0 不换行空格、U+2002 至 U+200A 的各类空格、U+202F 窄不换行空格、
			// U+205F 中等数学空格和 U+3000 全角空格。
			.replace(/[\u00A0\u2002-\u200A\u202F\u205F\u3000]/g, " ")
	);
}

function splitLinesWithEndings(content: string): string[] {
	return content.match(/[^\n]*\n|[^\n]+/g) ?? [];
}

interface LineSpan {
	start: number;
	end: number;
}

interface MatchedEdit {
	editIndex: number;
	matchIndex: number;
	matchLength: number;
	newText: string;
}

/** 将从 `matchIndex` 开始的 `matchLength` 个字符替换为 `newText`。 */
export type TextReplacement = Pick<MatchedEdit, "matchIndex" | "matchLength" | "newText">;

function getLineSpans(content: string): LineSpan[] {
	let offset = 0;
	return splitLinesWithEndings(content).map((line) => {
		const span = { start: offset, end: offset + line.length };
		offset = span.end;
		return span;
	});
}

function getReplacementLineRange(lines: LineSpan[], replacement: TextReplacement) {
	const replacementStart = replacement.matchIndex;
	const replacementEnd = replacement.matchIndex + replacement.matchLength;

	let startLine = -1;
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		if (replacementStart >= line.start && replacementStart < line.end) {
			startLine = i;
			break;
		}
	}
	if (startLine === -1) {
		throw new Error("Replacement range is outside the base content.");
	}

	let endLine = startLine;
	while (endLine < lines.length && lines[endLine].end < replacementEnd) {
		endLine++;
	}
	if (endLine >= lines.length) {
		throw new Error("Replacement range is outside the base content.");
	}

	return { startLine, endLine: endLine + 1 };
}

function applyReplacements(content: string, replacements: TextReplacement[], offset = 0): string {
	let result = content;
	for (let i = replacements.length - 1; i >= 0; i--) {
		const replacement = replacements[i];
		const matchIndex = replacement.matchIndex - offset;
		result =
			result.substring(0, matchIndex) + replacement.newText + result.substring(matchIndex + replacement.matchLength);
	}
	return result;
}

/**
 * 将基于 `baseContent` 匹配的替换映射回 `originalContent`，保留未改动的原始行。
 *
 * 若基准文本是原文的规范化副本，就将每次替换扩展到它实际涉及的整行，仅从规范化副本重写这些行。按实际替换区间定位，
 * 避免内容相同的规范化行被错误对齐。
 */
function widenReplacementsToLines(
	originalContent: string,
	baseContent: string,
	replacements: TextReplacement[],
): TextReplacement[] {
	const originalLines = getLineSpans(originalContent);
	const baseLines = getLineSpans(baseContent);
	if (originalLines.length !== baseLines.length) {
		throw new Error("Cannot preserve unchanged lines because the base content has a different line count.");
	}

	const groups: Array<{ startLine: number; endLine: number; replacements: TextReplacement[] }> = [];
	const sortedReplacements = [...replacements].sort((a, b) => a.matchIndex - b.matchIndex);
	for (const replacement of sortedReplacements) {
		const range = getReplacementLineRange(baseLines, replacement);
		const current = groups[groups.length - 1];
		if (current && range.startLine < current.endLine) {
			current.endLine = Math.max(current.endLine, range.endLine);
			current.replacements.push(replacement);
			continue;
		}
		groups.push({ ...range, replacements: [replacement] });
	}

	return groups.map((group) => {
		const groupStartOffset = baseLines[group.startLine].start;
		const groupEndOffset = baseLines[group.endLine - 1].end;
		const originalStart = originalLines[group.startLine].start;
		return {
			matchIndex: originalStart,
			matchLength: originalLines[group.endLine - 1].end - originalStart,
			newText: applyReplacements(
				baseContent.slice(groupStartOffset, groupEndOffset),
				group.replacements,
				groupStartOffset,
			),
		};
	});
}

export interface FuzzyMatchResult {
	/** 是否找到匹配项。 */
	found: boolean;
	/** 匹配起点在实际替换所用文本中的下标。 */
	index: number;
	/** 匹配文本的长度。 */
	matchLength: number;
	/** 是否使用模糊匹配，false 表示精确匹配。 */
	usedFuzzyMatch: boolean;
	/**
	 * 用于执行替换的文本。精确匹配时为原文，模糊匹配时为规范化文本。
	 */
	contentForReplacement: string;
}

export interface Edit {
	oldText: string;
	newText: string;
}

export interface AppliedEditsResult {
	baseContent: string;
	newContent: string;
	/** 将 `baseContent` 变换成 `newContent` 的有序替换列表。 */
	replacements: TextReplacement[];
}

/**
 * 在 content 中查找 oldText，先精确匹配再模糊匹配。
 * 模糊匹配返回的 contentForReplacement 已去除行尾空白，
 * 并将 Unicode 引号和破折号等转换为 ASCII 字符。
 */
export function fuzzyFindText(content: string, oldText: string): FuzzyMatchResult {
	// 优先尝试精确匹配。
	const exactIndex = content.indexOf(oldText);
	if (exactIndex !== -1) {
		return {
			found: true,
			index: exactIndex,
			matchLength: oldText.length,
			usedFuzzyMatch: false,
			contentForReplacement: content,
		};
	}

	// 模糊匹配全程在规范化文本上进行。
	const fuzzyContent = normalizeForFuzzyMatch(content);
	const fuzzyOldText = normalizeForFuzzyMatch(oldText);
	const fuzzyIndex = fuzzyContent.indexOf(fuzzyOldText);

	if (fuzzyIndex === -1) {
		return {
			found: false,
			index: -1,
			matchLength: 0,
			usedFuzzyMatch: false,
			contentForReplacement: content,
		};
	}

	// 模糊匹配返回规范化文本中的偏移。调用方据此计算替换，再决定哪些规范化后的内容需要写回原文。
	return {
		found: true,
		index: fuzzyIndex,
		matchLength: fuzzyOldText.length,
		usedFuzzyMatch: true,
		contentForReplacement: fuzzyContent,
	};
}

function countOccurrences(content: string, oldText: string): number {
	const fuzzyContent = normalizeForFuzzyMatch(content);
	const fuzzyOldText = normalizeForFuzzyMatch(oldText);
	return fuzzyContent.split(fuzzyOldText).length - 1;
}

function getNotFoundError(path: string, editIndex: number, totalEdits: number): Error {
	if (totalEdits === 1) {
		return new Error(
			`Could not find the exact text in ${path}. The old text must match exactly including all whitespace and newlines.`,
		);
	}
	return new Error(
		`Could not find edits[${editIndex}] in ${path}. The oldText must match exactly including all whitespace and newlines.`,
	);
}

function getDuplicateError(path: string, editIndex: number, totalEdits: number, occurrences: number): Error {
	if (totalEdits === 1) {
		return new Error(
			`Found ${occurrences} occurrences of the text in ${path}. The text must be unique. Please provide more context to make it unique.`,
		);
	}
	return new Error(
		`Found ${occurrences} occurrences of edits[${editIndex}] in ${path}. Each oldText must be unique. Please provide more context to make it unique.`,
	);
}

function getEmptyOldTextError(path: string, editIndex: number, totalEdits: number): Error {
	if (totalEdits === 1) {
		return new Error(`oldText must not be empty in ${path}.`);
	}
	return new Error(`edits[${editIndex}].oldText must not be empty in ${path}.`);
}

function getNoChangeError(path: string, totalEdits: number): Error {
	if (totalEdits === 1) {
		return new Error(
			`No changes made to ${path}. The replacement produced identical content. This might indicate an issue with special characters or the text not existing as expected.`,
		);
	}
	return new Error(`No changes made to ${path}. The replacements produced identical content.`);
}

/**
 * 对统一为 LF 的文本应用一项或多项替换。
 *
 * 所有编辑都对同一份原文匹配，再按位置倒序应用以保持偏移稳定。若有任意一项需要模糊匹配，则在模糊匹配所用的规范化文本中完成替换，
 * 再按行覆盖原文，保留未改动行块的原始字节。
 */
export function applyEditsToNormalizedContent(
	normalizedContent: string,
	edits: Edit[],
	path: string,
): AppliedEditsResult {
	const normalizedEdits = edits.map((edit) => ({
		oldText: normalizeToLF(edit.oldText),
		newText: normalizeToLF(edit.newText),
	}));

	for (let i = 0; i < normalizedEdits.length; i++) {
		if (normalizedEdits[i].oldText.length === 0) {
			throw getEmptyOldTextError(path, i, normalizedEdits.length);
		}
	}

	const initialMatches = normalizedEdits.map((edit) => fuzzyFindText(normalizedContent, edit.oldText));
	const usedFuzzyMatch = initialMatches.some((match) => match.usedFuzzyMatch);
	const replacementBaseContent = usedFuzzyMatch ? normalizeForFuzzyMatch(normalizedContent) : normalizedContent;

	const matchedEdits: MatchedEdit[] = [];
	for (let i = 0; i < normalizedEdits.length; i++) {
		const edit = normalizedEdits[i];
		const matchResult = fuzzyFindText(replacementBaseContent, edit.oldText);
		if (!matchResult.found) {
			throw getNotFoundError(path, i, normalizedEdits.length);
		}

		const occurrences = countOccurrences(replacementBaseContent, edit.oldText);
		if (occurrences > 1) {
			throw getDuplicateError(path, i, normalizedEdits.length, occurrences);
		}

		matchedEdits.push({
			editIndex: i,
			matchIndex: matchResult.index,
			matchLength: matchResult.matchLength,
			newText: edit.newText,
		});
	}

	matchedEdits.sort((a, b) => a.matchIndex - b.matchIndex);
	for (let i = 1; i < matchedEdits.length; i++) {
		const previous = matchedEdits[i - 1];
		const current = matchedEdits[i];
		if (previous.matchIndex + previous.matchLength > current.matchIndex) {
			throw new Error(
				`edits[${previous.editIndex}] and edits[${current.editIndex}] overlap in ${path}. Merge them into one edit or target disjoint regions.`,
			);
		}
	}

	const baseContent = normalizedContent;
	const replacements = usedFuzzyMatch
		? widenReplacementsToLines(normalizedContent, replacementBaseContent, matchedEdits)
		: matchedEdits;
	const newContent = applyReplacements(baseContent, replacements);

	if (baseContent === newContent) {
		throw getNoChangeError(path, normalizedEdits.length);
	}

	return { baseContent, newContent, replacements };
}

/** 生成标准的统一差异补丁。 */
export function generateUnifiedPatch(path: string, oldContent: string, newContent: string, contextLines = 4): string {
	return Diff.createTwoFilesPatch(path, path, oldContent, newContent, undefined, undefined, {
		context: contextLines,
		headerOptions: Diff.FILE_HEADERS_ONLY,
	});
}

/**
 * 生成带行号和上下文的可读差异，同时返回差异字符串及新文件中首处改动的行号。
 */
export function generateDiffString(
	oldContent: string,
	newContent: string,
	contextLines = 4,
): { diff: string; firstChangedLine: number | undefined } {
	const lineNumWidth = String(Math.max(countLines(oldContent), countLines(newContent))).length;
	const { output, firstChangedLine } = formatDisplayDiff(
		Diff.diffLines(oldContent, newContent),
		1,
		1,
		lineNumWidth,
		contextLines,
	);
	return { diff: output.join("\n"), firstChangedLine };
}

/** 按 `text.split("\n").length` 的规则统计行数，避免构造数组。 */
function countLines(text: string): number {
	return countLineFeeds(text, 0, text.length) + 1;
}

function countLineFeeds(text: string, start: number, end: number): number {
	let count = 0;
	for (let index = text.indexOf("\n", start); index !== -1 && index < end; index = text.indexOf("\n", index + 1)) {
		count++;
	}
	return count;
}

/** 将 jsdiff 的行片段格式化为可读差异，新旧行号均从给定的编号开始，首行为 1。 */
function formatDisplayDiff(
	parts: Diff.ChangeObject<string>[],
	oldStartLine: number,
	newStartLine: number,
	lineNumWidth: number,
	contextLines: number,
): { output: string[]; firstChangedLine: number | undefined } {
	const output: string[] = [];

	let oldLineNum = oldStartLine;
	let newLineNum = newStartLine;
	let lastWasChange = false;
	let firstChangedLine: number | undefined;

	for (let i = 0; i < parts.length; i++) {
		const part = parts[i];
		const raw = part.value.split("\n");
		if (raw[raw.length - 1] === "") {
			raw.pop();
		}

		if (part.added || part.removed) {
			// 记录新文件中首处改动的行号。
			if (firstChangedLine === undefined) {
				firstChangedLine = newLineNum;
			}

			// 显示变更行。
			for (const line of raw) {
				if (part.added) {
					const lineNum = String(newLineNum).padStart(lineNumWidth, " ");
					output.push(`+${lineNum} ${line}`);
					newLineNum++;
				} else {
					// 删除行。
					const lineNum = String(oldLineNum).padStart(lineNumWidth, " ");
					output.push(`-${lineNum} ${line}`);
					oldLineNum++;
				}
			}
			lastWasChange = true;
		} else {
			// 上下文只显示改动前后的少量行。
			const nextPartIsChange = i < parts.length - 1 && (parts[i + 1].added || parts[i + 1].removed);
			const hasLeadingChange = lastWasChange;
			const hasTrailingChange = nextPartIsChange;

			if (hasLeadingChange && hasTrailingChange) {
				if (raw.length <= contextLines * 2) {
					for (const line of raw) {
						const lineNum = String(oldLineNum).padStart(lineNumWidth, " ");
						output.push(` ${lineNum} ${line}`);
						oldLineNum++;
						newLineNum++;
					}
				} else {
					const leadingLines = raw.slice(0, contextLines);
					const trailingLines = raw.slice(raw.length - contextLines);
					const skippedLines = raw.length - leadingLines.length - trailingLines.length;

					for (const line of leadingLines) {
						const lineNum = String(oldLineNum).padStart(lineNumWidth, " ");
						output.push(` ${lineNum} ${line}`);
						oldLineNum++;
						newLineNum++;
					}

					output.push(` ${"".padStart(lineNumWidth, " ")} ...`);
					oldLineNum += skippedLines;
					newLineNum += skippedLines;

					for (const line of trailingLines) {
						const lineNum = String(oldLineNum).padStart(lineNumWidth, " ");
						output.push(` ${lineNum} ${line}`);
						oldLineNum++;
						newLineNum++;
					}
				}
			} else if (hasLeadingChange) {
				const shownLines = raw.slice(0, contextLines);
				const skippedLines = raw.length - shownLines.length;

				for (const line of shownLines) {
					const lineNum = String(oldLineNum).padStart(lineNumWidth, " ");
					output.push(` ${lineNum} ${line}`);
					oldLineNum++;
					newLineNum++;
				}

				if (skippedLines > 0) {
					output.push(` ${"".padStart(lineNumWidth, " ")} ...`);
					oldLineNum += skippedLines;
					newLineNum += skippedLines;
				}
			} else if (hasTrailingChange) {
				const skippedLines = Math.max(0, raw.length - contextLines);
				if (skippedLines > 0) {
					output.push(` ${"".padStart(lineNumWidth, " ")} ...`);
					oldLineNum += skippedLines;
					newLineNum += skippedLines;
				}

				for (const line of raw.slice(skippedLines)) {
					const lineNum = String(oldLineNum).padStart(lineNumWidth, " ");
					output.push(` ${lineNum} ${line}`);
					oldLineNum++;
					newLineNum++;
				}
			} else {
				// 完全跳过这些上下文行。
				oldLineNum += raw.length;
				newLineNum += raw.length;
			}

			lastWasChange = false;
		}
	}

	return { output, firstChangedLine };
}

/** 编辑工具在详情中返回的可读差异和统一差异补丁。 */
export interface EditDiff {
	diff: string;
	patch: string;
	firstChangedLine: number | undefined;
}

/**
 * 每个替换区间两侧参与差异计算的未修改行数。取值远大于实际显示的 4 行上下文，使 jsdiff 在局部窗口内的对齐尽量接近整文件对齐。
 */
const DIFF_WINDOW_MARGIN_LINES = 32;

/**
 * 只在各替换位置附近计算差异，使耗时和内存占用随改动规模增长。
 * 结果与对全文调用 generateDiffString 和 generateUnifiedPatch 基本一致，
 * 连续重复行的对齐位置可能因局部窗口而有差别。
 */
export function generateEditDiff(
	path: string,
	baseContent: string,
	newContent: string,
	replacements: TextReplacement[],
	contextLines = 4,
): EditDiff {
	const lineNumWidth = String(Math.max(countLines(baseContent), countLines(newContent))).length;
	const skipMarker = ` ${"".padStart(lineNumWidth, " ")} ...`;
	const output: string[] = [];
	const hunks: Diff.StructuredPatchHunk[] = [];
	let firstChangedLine: number | undefined;
	for (const window of getDiffWindows(baseContent, replacements)) {
		const oldText = baseContent.slice(window.oldStart, window.oldEnd);
		const newText = newContent.slice(window.newStart, window.newEnd);
		const shown = formatDisplayDiff(
			Diff.diffLines(oldText, newText),
			window.oldLine + 1,
			window.newLine + 1,
			lineNumWidth,
			contextLines,
		);
		firstChangedLine ??= shown.firstChangedLine;
		// 同一段未变行两侧的窗口都会生成省略标记，整文件差异中只保留一个。
		if (output.at(-1) === skipMarker && shown.output[0] === skipMarker) shown.output.shift();
		// 用循环逐行追加。对大量替换行使用 push(...lines) 可能导致调用栈溢出。
		for (const line of shown.output) output.push(line);
		const patch = Diff.structuredPatch(path, path, oldText, newText, undefined, undefined, { context: contextLines });
		for (const hunk of patch.hunks) {
			hunks.push({ ...hunk, oldStart: hunk.oldStart + window.oldLine, newStart: hunk.newStart + window.newLine });
		}
	}
	const patch = Diff.formatPatch(
		{ oldFileName: path, newFileName: path, oldHeader: undefined, newHeader: undefined, hunks },
		Diff.FILE_HEADERS_ONLY,
	);
	return { diff: output.join("\n"), patch, firstChangedLine };
}

/** 围绕一处或多处替换的新旧文本对应区间，记录偏移和从 0 开始的首行下标。 */
interface DiffWindow {
	oldStart: number;
	oldEnd: number;
	oldLine: number;
	newStart: number;
	newEnd: number;
	newLine: number;
}

/** 包含 `offset` 的行的起始位置。 */
function lineStartBefore(text: string, offset: number): number {
	// lastIndexOf 会将负数位置视为 0，导致误匹配偏移 0 处的换行符。
	return offset === 0 ? 0 : text.lastIndexOf("\n", offset - 1) + 1;
}

/** 围绕有序且互不相交的替换区间生成带余量的整行窗口，并合并相互重叠的窗口。 */
function getDiffWindows(baseContent: string, replacements: TextReplacement[]): DiffWindow[] {
	const windows: DiffWindow[] = [];
	// 记录此前各次替换累计产生的偏移量差和行数差，以及统计行数所用的游标。
	let offsetDelta = 0;
	let lineDelta = 0;
	let cursorOffset = 0;
	let cursorLine = 0;
	for (const replacement of replacements) {
		const matchEnd = replacement.matchIndex + replacement.matchLength;
		let start = lineStartBefore(baseContent, replacement.matchIndex);
		for (let i = 0; i < DIFF_WINDOW_MARGIN_LINES && start > 0; i++) {
			start = lineStartBefore(baseContent, start - 1);
		}
		let end = matchEnd;
		for (let i = 0; i <= DIFF_WINDOW_MARGIN_LINES && end < baseContent.length; i++) {
			const lineFeed = baseContent.indexOf("\n", i === 0 ? Math.max(matchEnd - 1, replacement.matchIndex) : end);
			end = lineFeed === -1 ? baseContent.length : lineFeed + 1;
		}
		const replacementOffsetDelta = replacement.newText.length - replacement.matchLength;
		const replacementLineDelta =
			countLineFeeds(replacement.newText, 0, replacement.newText.length) -
			countLineFeeds(baseContent, replacement.matchIndex, matchEnd);
		const previous = windows.at(-1);
		if (previous && start <= previous.oldEnd) {
			previous.oldEnd = Math.max(previous.oldEnd, end);
			previous.newEnd = previous.oldEnd + offsetDelta + replacementOffsetDelta;
		} else {
			cursorLine += countLineFeeds(baseContent, cursorOffset, start);
			cursorOffset = start;
			windows.push({
				oldStart: start,
				oldEnd: end,
				oldLine: cursorLine,
				newStart: start + offsetDelta,
				newEnd: end + offsetDelta + replacementOffsetDelta,
				newLine: cursorLine + lineDelta,
			});
		}
		offsetDelta += replacementOffsetDelta;
		lineDelta += replacementLineDelta;
	}
	return windows;
}

export interface EditDiffResult {
	diff: string;
	firstChangedLine: number | undefined;
}

export interface EditDiffError {
	error: string;
}

/** 与 `edit` 及其预览一致，文件访问失败时优先报告错误码。 */
export function accessErrorText(error: unknown): string {
	return error instanceof Error && "code" in error ? `Error code: ${error.code}` : String(error);
}

/**
 * 计算一项或多项编辑的差异，不实际写入。
 */
export async function computeEditsDiff(
	path: string,
	edits: Edit[],
	cwd: string,
): Promise<EditDiffResult | EditDiffError> {
	try {
		// 按编辑工具的规则定位文件，检查文件是否存在且可读。
		const lookup = await findFile(
			readCandidates(path, cwd),
			(candidate) => access(candidate, constants.R_OK),
			"local",
		);
		const { spelling: shown, absolutePath } = lookup.candidate;
		if (lookup.kind === "failed")
			return { error: `Could not edit file: ${shown}. ${accessErrorText(lookup.error)}.` };

		// 读取文件。
		const rawContent = await readFile(absolutePath, "utf-8");

		// 匹配前去掉 BOM，模型给出的 oldText 不会包含不可见的 BOM。
		const { text: content } = splitBom(rawContent);
		const normalizedContent = normalizeToLF(content);
		const { baseContent, newContent, replacements } = applyEditsToNormalizedContent(normalizedContent, edits, shown);

		// 生成差异。
		const { diff, firstChangedLine } = generateEditDiff(shown, baseContent, newContent, replacements);
		return { diff, firstChangedLine };
	} catch (err) {
		return { error: err instanceof Error ? err.message : String(err) };
	}
}

/**
 * 计算单项编辑的差异，不实际写入。为单次编辑提供简便的调用方式。
 */
export async function computeEditDiff(
	path: string,
	oldText: string,
	newText: string,
	cwd: string,
): Promise<EditDiffResult | EditDiffError> {
	return computeEditsDiff(path, [{ oldText, newText }], cwd);
}
