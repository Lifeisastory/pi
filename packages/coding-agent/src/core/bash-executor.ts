/**
 * 执行 Bash 命令，支持流式输出和取消。调用方可注入执行环境，输出清理、截断和保存逻辑由此模块统一处理。
 */

import { splitIncompleteAnsiSuffix, stripAnsi } from "../utils/ansi.ts";
import { createOutputFileStream, type OutputFileStream } from "../utils/output-files.ts";
import { sanitizeBinaryOutput } from "../utils/shell.ts";
import type { BashOperations } from "./tools/bash.ts";
import { DEFAULT_MAX_BYTES, truncateTail } from "./tools/truncate.ts";

// ============================================================================
// 类型定义
// ============================================================================

export interface BashExecutorOptions {
	/** 逐块接收已清理的输出。 */
	onChunk?: (chunk: string) => void;
	/** 用于取消命令的 AbortSignal。 */
	signal?: AbortSignal;
}

export interface BashResult {
	/** 合并后的标准输出和标准错误，已清理，可能经过截断。 */
	output: string;
	/** 进程退出码。进程被终止或命令被取消时为 undefined。 */
	exitCode: number | undefined;
	/** 命令是否已通过信号取消。 */
	cancelled: boolean;
	/** 输出是否被截断。 */
	truncated: boolean;
	/** 输出超过截断阈值且成功保存时，记录完整输出的临时文件路径。 */
	fullOutputPath?: string;
	/** 输出超过截断阈值且保存失败时，记录失败原因。 */
	fullOutputError?: string;
}

// ============================================================================
// 执行逻辑
// ============================================================================

/**
 * 用自定义 BashOperations 执行命令，可用于 SSH 或容器等远程执行场景。
 */
export async function executeBashWithOperations(
	command: string,
	cwd: string,
	operations: BashOperations,
	options?: BashExecutorOptions,
): Promise<BashResult> {
	const outputChunks: string[] = [];
	let outputBytes = 0;
	let discardedOutput = false;
	const maxOutputBytes = DEFAULT_MAX_BYTES * 2;

	let tempFile: OutputFileStream | undefined;
	let totalBytes = 0;
	// 命令结束后，遗留进程继续写出的内容不计入命令结果。
	let acceptingOutput = true;

	const ensureTempFile = () => {
		if (tempFile) {
			return;
		}
		tempFile = createOutputFileStream("pi-bash", ".log");
		for (const chunk of outputChunks) {
			tempFile.write(chunk);
		}
	};

	const decoder = new TextDecoder();
	// 保留上一块末尾不完整的转义序列，等下一块补齐。
	let pendingAnsi = "";

	const appendText = (rawText: string) => {
		// 去除 ANSI 序列，替换无效二进制字符，统一换行符。
		const text = sanitizeBinaryOutput(stripAnsi(rawText)).replace(/\r/g, "");
		if (!text) {
			return;
		}

		// 超过阈值后开始写临时文件。
		if (totalBytes > DEFAULT_MAX_BYTES) {
			ensureTempFile();
		}

		tempFile?.write(text);

		// 滚动保留最近一段输出。
		outputChunks.push(text);
		outputBytes += text.length;
		while (outputBytes > maxOutputBytes && outputChunks.length > 1) {
			const removed = outputChunks.shift()!;
			outputBytes -= removed.length;
			discardedOutput = true;
		}

		// 通过回调逐块推送输出。
		if (options?.onChunk) {
			options.onChunk(text);
		}
	};

	const onData = (data: Buffer) => {
		if (!acceptingOutput) {
			return;
		}
		totalBytes += data.length;
		const { complete, pending } = splitIncompleteAnsiSuffix(pendingAnsi + decoder.decode(data, { stream: true }));
		pendingAnsi = pending;
		appendText(complete);
	};

	const flushOutput = () => {
		const rest = pendingAnsi + decoder.decode();
		pendingAnsi = "";
		appendText(rest);
	};

	let exitCode: number | null = null;
	try {
		({ exitCode } = await operations.exec(command, cwd, { onData, signal: options?.signal }));
	} catch (err) {
		// 命令中止时仍返回已产生的输出。
		if (!options?.signal?.aborted) {
			acceptingOutput = false;
			await tempFile?.close();
			throw err;
		}
	}
	// 命令结束时就确定结果。下方关闭文件需要时间，期间收到的中止信号或额外输出都不应再改变结果。
	acceptingOutput = false;
	const cancelled = options?.signal?.aborted ?? false;

	flushOutput();
	const fullOutput = outputChunks.join("");
	const truncationResult = truncateTail(fullOutput);
	if (truncationResult.truncated) {
		ensureTempFile();
	}
	// 保存失败时丢弃文件，结果只保留内存中的末尾内容，不返回路径。
	const saved = await tempFile?.close();
	const truncated = discardedOutput || truncationResult.truncated;

	return {
		output: truncationResult.truncated ? truncationResult.content : fullOutput,
		exitCode: cancelled ? undefined : (exitCode ?? undefined),
		cancelled,
		truncated,
		fullOutputPath: saved?.kind === "saved" ? saved.path : undefined,
		// 是否打开文件由原始字节数决定。去掉 ANSI 序列和回车后，输出可能无需截断，此时即使写文件失败也没有内容丢失。
		...(truncated && saved?.kind === "failed" ? { fullOutputError: saved.error } : {}),
	};
}
