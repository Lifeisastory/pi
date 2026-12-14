/** 按文件路径协调修改顺序。只要候选路径重叠，后来的操作就要等待前一个操作结束。 */

import { realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { getPathComparisonKey } from "../../utils/paths.ts";

const fileMutationQueues = new Map<string, Promise<void>>();
let registrationQueue = Promise.resolve();

// 此处只计算队列键，与 path-utils 的 isAbsence 查找规则不同。
// 位于普通文件之下的路径（ENOTDIR）也没有真实路径。
function isMissingPathError(error: unknown): boolean {
	return (
		typeof error === "object" &&
		error !== null &&
		"code" in error &&
		(error.code === "ENOENT" || error.code === "ENOTDIR")
	);
}

// 还要遵循平台的大小写规则。文件尚不存在时无法取得真实路径，
// 否则 Windows 会为同一文件的 `a.txt` 和 `A.txt` 分配不同队列。
async function getMutationQueueKey(filePath: string): Promise<string> {
	const resolvedPath = resolve(filePath);
	try {
		return getPathComparisonKey(await realpath(resolvedPath));
	} catch (error) {
		if (isMissingPathError(error)) {
			return getPathComparisonKey(resolvedPath);
		}
		throw error;
	}
}

/**
 * 同一文件的修改串行执行，不同文件的操作仍可并行。
 */
export async function withFileMutationQueue<T>(filePath: string, fn: () => Promise<T>): Promise<T> {
	return withFileMutationQueues([filePath], fn);
}

/**
 * 按请求顺序排在 `filePaths` 中任一路径已有的修改之后。
 * 适用于在 `fn` 内从多种路径拼写（`readCandidates`）中选择目标的工具。第一项为原始路径，其余为备选。
 * 若因链接循环或文件名过长等原因无法解析，就按路径字面值排队，由实际查找过程报告选中路径的错误。没有共同候选路径的操作仍可并行。
 */
export async function withFileMutationQueues<T>(filePaths: readonly string[], fn: () => Promise<T>): Promise<T> {
	const registration = registrationQueue.then(async () => {
		const [written, ...others] = filePaths;
		const keys = [
			...new Set(
				await Promise.all([
					getMutationQueueKey(written),
					...others.map((filePath) =>
						getMutationQueueKey(filePath).catch(() => getPathComparisonKey(resolve(filePath))),
					),
				]),
			),
		];
		const currentQueues = keys.map((key) => fileMutationQueues.get(key) ?? Promise.resolve());

		let releaseNext!: () => void;
		const nextQueue = new Promise<void>((resolveQueue) => {
			releaseNext = resolveQueue;
		});
		const currentQueue = Promise.all(currentQueues);
		const chainedQueue = currentQueue.then(() => nextQueue);
		for (const key of keys) fileMutationQueues.set(key, chainedQueue);

		return { keys, currentQueue, chainedQueue, releaseNext };
	});
	registrationQueue = registration.then(
		() => undefined,
		() => undefined,
	);

	const { keys, currentQueue, chainedQueue, releaseNext } = await registration;
	await currentQueue;
	try {
		return await fn();
	} finally {
		releaseNext();
		for (const key of keys) {
			if (fileMutationQueues.get(key) === chainedQueue) {
				fileMutationQueues.delete(key);
			}
		}
	}
}
