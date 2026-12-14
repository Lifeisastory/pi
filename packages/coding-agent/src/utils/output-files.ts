/**
 * 集中管理 Pi 写出的文件，便于模型访问未完整显示的内容，例如被截断的工具输出、二进制资源或脚本生成的图片。
 * 所有输出文件都在这里创建，目前存入操作系统的临时目录。
 */

import { randomBytes } from "node:crypto";
import { createWriteStream, type WriteStream } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** 输出可能含有私密数据，文件只允许当前用户读取。 */
const OUTPUT_FILE_MODE = 0o600;

/**
 * 生成尚未使用的新路径，格式为 `<dir>/<prefix>-<随机十六进制串><extension>`，
 * 其中 `extension` 包含点号。
 */
function createOutputFilePath(prefix: string, extension: string): string {
	return join(tmpdir(), `${prefix}-${randomBytes(8).toString("hex")}${extension}`);
}

/** 将 `data` 写入新的输出文件并返回路径。 */
export async function writeOutputFile(prefix: string, extension: string, data: string | Uint8Array): Promise<string> {
	const path = createOutputFilePath(prefix, extension);
	// 使用 `wx` 避免跟随其他人在目标位置放置的链接。
	await writeFile(path, data, { mode: OUTPUT_FILE_MODE, flag: "wx" });
	return path;
}

/** 记录流式输出最终保存的完整文件或保存失败原因。 */
export type OutputFileResult = { kind: "saved"; path: string } | { kind: "failed"; error: string };

/**
 * 在接收流式输出的同时写入文件。磁盘满、超出配额或临时目录不可写等打开和写入错误会异步触发流事件，未处理会导致进程崩溃。
 * 因此不向外抛错，首次失败即丢弃文件，由 `close()` 返回原因。
 */
export interface OutputFileStream {
	/** 写入尚未失败时为 `saved`，只有 `close()` 完成后文件才算完整。 */
	readonly result: OutputFileResult;
	write(data: string | Uint8Array): void;
	/** 刷新并关闭文件。返回的 Promise 不会被拒绝。 */
	close(): Promise<OutputFileResult>;
}

/** 为流式输出打开新文件。 */
export function createOutputFileStream(prefix: string, extension: string): OutputFileStream {
	const path = createOutputFilePath(prefix, extension);
	const stream: WriteStream = createWriteStream(path, { mode: OUTPUT_FILE_MODE, flags: "wx" });
	let result: OutputFileResult = { kind: "saved", path };
	let opened = false;
	let removed: Promise<void> | undefined;
	stream.once("open", () => {
		opened = true;
	});
	stream.on("error", (cause) => {
		if (result.kind === "saved") result = { kind: "failed", error: cause.message };
		// 不保留可能被误认为完整输出的残缺文件。若打开失败（例如 `wx` 遇到已有文件），不得删除目标路径，因为该文件不属于本次操作。
		if (opened) removed ??= rm(path, { force: true }).catch(() => {});
	});
	// 等待 `close`。即使触发了 `finish`，关闭描述符时仍可能报错，例如配额限制、
	// NFS 或 FUSE 文件系统延迟报告 ENOSPC 或 EDQUOT。这些错误都先于 `close` 发生。
	const closed = new Promise<void>((resolve) => stream.once("close", resolve));
	return {
		get result() {
			return result;
		},
		write(data) {
			// 写入失败或调用 `close()` 后禁止继续写入，避免 `end()` 后的写入使文件失效。
			if (result.kind === "saved" && stream.writable) stream.write(data);
		},
		async close() {
			// 因错误销毁的流已开始关闭，此时调用 `end()` 不起作用。
			if (!stream.destroyed) stream.end();
			await closed;
			await removed;
			return result;
		},
	};
}
