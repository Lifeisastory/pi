// 通过垃圾回收测量函数分配的字节数并按需回收，供成本上限和泄漏测试使用。
import { GCProfiler, getHeapStatistics, setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

setFlagsFromString("--expose-gc");
const gc = runInNewContext("gc") as () => void;

/** 执行数次完整垃圾回收，期间让出执行权，等待终结器和弱引用处理完成。 */
export async function collectGarbage(): Promise<void> {
	for (let round = 0; round < 4; round++) {
		await new Promise((resolve) => setImmediate(resolve));
		gc();
	}
}

/**
 * 反复执行 `collectGarbage`，直到所有引用的目标均释放或已执行 `rounds` 轮。
 * 慢机器上，尚未完成的收尾操作（如下一次事件循环才关闭的流）可能让目标多存活几轮，真正的强引用会让目标始终留存。
 */
export async function collectUntilReleased(references: readonly WeakRef<object>[], rounds = 50): Promise<void> {
	for (let round = 0; round < rounds && references.some((reference) => reference.deref() !== undefined); round++) {
		await collectGarbage();
	}
}

/** `run` 在 JavaScript 堆上分配的字节数，包含执行期间已回收的垃圾，即堆增量加每次回收释放的空间。 */
export async function allocatedBytes(run: () => unknown): Promise<number> {
	gc();
	const profiler = new GCProfiler();
	profiler.start();
	const before = getHeapStatistics().used_heap_size;
	await run();
	const after = getHeapStatistics().used_heap_size;
	const { statistics } = profiler.stop();
	let freed = 0;
	for (const collection of statistics) {
		freed += collection.beforeGC.heapStatistics.usedHeapSize - collection.afterGC.heapStatistics.usedHeapSize;
	}
	return after - before + freed;
}

/** 没有其他引用持有目标时，检查 `reference` 指向的对象能否被回收。 */
export async function isCollected(reference: WeakRef<object>): Promise<boolean> {
	await collectGarbage();
	return reference.deref() === undefined;
}
