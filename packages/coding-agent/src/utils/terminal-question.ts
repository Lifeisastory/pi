import { createInterface } from "node:readline/promises";

/** 从标准输入读取一行，收到中止信号、Ctrl+C 或 EOF 时拒绝请求，结束时始终关闭 readline。 */
export async function questionTerminal(
	message: string,
	options: {
		output: NodeJS.WritableStream;
		signal: AbortSignal;
		/** 仅在 Ctrl+C 或 EOF 时调用。调用方主动取消本次提问时不触发。 */
		onInterrupt?: () => void;
	},
): Promise<string> {
	const readline = createInterface({ input: process.stdin, output: options.output });
	const interrupted = new AbortController();
	// EOF 会关闭 readline 却不结束等待中的提问。Ctrl+C 通常只会暂停读取。
	const onInterrupt = () => interrupted.abort();
	readline.on("SIGINT", onInterrupt);
	readline.on("close", onInterrupt);
	try {
		return await readline.question(message, { signal: AbortSignal.any([options.signal, interrupted.signal]) });
	} catch (error) {
		if (interrupted.signal.aborted) options.onInterrupt?.();
		throw error;
	} finally {
		readline.off("close", onInterrupt);
		readline.off("SIGINT", onInterrupt);
		readline.close();
	}
}
