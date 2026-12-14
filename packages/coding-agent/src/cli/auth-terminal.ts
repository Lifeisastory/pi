import { questionTerminal } from "../utils/terminal-question.ts";

/** 终端认证命令共用的输出接口。 */
export interface AuthOutput {
	write(line: string): void;
	error(line: string): void;
}

/** `pi auth login` 使用的逐行终端输入输出接口。`signal` 触发中止时，等待输入的操作以拒绝结束。 */
export interface LoginTerminal extends AuthOutput {
	/** 标准输入和标准输出是否都连接到终端。交互式登录需要此条件。 */
	interactive: boolean;
	question(message: string, signal: AbortSignal): Promise<string>;
	/** 读取一行，输入时不回显。 */
	secret(message: string, signal: AbortSignal): Promise<string>;
}

/**
 * 使用标准输入和标准输出。普通提问时按 Ctrl+C 或遇到 EOF，或者输入密钥时按 Ctrl+C，
 * 都会触发 `onInterrupt`。
 */
export function createProcessLoginTerminal(onInterrupt: () => void): LoginTerminal {
	return {
		interactive: process.stdin.isTTY === true && process.stdout.isTTY === true,
		write: (line) => process.stdout.write(`${line}\n`),
		error: (line) => process.stderr.write(`${line}\n`),
		question: (message, signal) => questionTerminal(message, { signal, output: process.stdout, onInterrupt }),
		secret: (message, signal) => readSecret(message, signal, onInterrupt),
	};
}

function readSecret(message: string, signal: AbortSignal, onInterrupt: () => void): Promise<string> {
	const stdin = process.stdin;
	return new Promise((resolve, reject) => {
		if (signal.aborted) {
			reject(new Error("Login cancelled"));
			return;
		}
		let value = "";
		const finish = () => {
			stdin.off("data", onData);
			signal.removeEventListener("abort", onAbort);
			stdin.setRawMode(false);
			stdin.pause();
			process.stdout.write("\n");
		};
		const onAbort = () => {
			finish();
			reject(new Error("Login cancelled"));
		};
		const onData = (data: Buffer) => {
			const chunk = data.toString("utf8");
			// 忽略方向键等按键产生的转义序列。
			if (chunk.startsWith("\u001b")) return;
			for (const char of chunk) {
				if (char === "\r" || char === "\n") {
					finish();
					resolve(value);
					return;
				}
				if (char === "\u0003") {
					onInterrupt();
					return;
				}
				if (char === "\u007f" || char === "\b") {
					value = Array.from(value).slice(0, -1).join("");
				} else if (char >= " ") {
					value += char;
				}
			}
		};
		process.stdout.write(message);
		stdin.setRawMode(true);
		stdin.resume();
		stdin.on("data", onData);
		signal.addEventListener("abort", onAbort, { once: true });
	});
}
