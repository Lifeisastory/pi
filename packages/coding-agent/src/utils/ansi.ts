/*
 * 本文件的部分代码源自以下项目：
 * - ansi-regex (https://github.com/chalk/ansi-regex)
 * - strip-ansi (https://github.com/chalk/strip-ansi)
 *
 * MIT License
 *
 * Copyright (c) Sindre Sorhus <sindresorhus@gmail.com> (https://sindresorhus.com)
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */

// 有效的字符串终止序列为 BEL、ESC\ 和 0x9c。
const ST = "(?:\\u0007|\\u001B\\u005C|\\u009C)";

// OSC 序列的形式为 ESC ] ... ST。
const OSC_START = "\\u001B\\]";

// CSI 及相关序列从 ESC/C1 开始，后接可选的中间字节、参数（支持 ; 和 :）以及终止字节。
// 仅在真正的 CSI 引导符（ESC [ 或 0x9B）后接受私有前缀（<、=、>），
// 以便完整去除 ESC[<35;59;1M 之类的 SGR 鼠标报告。单独的 ESC 后仍将这些字符视为终止字节，
// 避免 ESC = 或 ESC >（小键盘模式）吞掉后续数字。
const CSI_START = "(?:(?:\\u001B\\[|\\u009B)[<=>]|[\\u001B\\u009B][[\\]()#;?]*)(?:\\d{1,4}(?:[;:]\\d{0,4})*)?";
const CSI_FINAL = "[\\dA-PR-TZcf-nq-uy=><~]";

// 匹配完整序列。OSC 使用非贪婪匹配，遇到首个 ST 即结束。
const ansiRegex = new RegExp(`(?:${OSC_START}[\\s\\S]*?${ST})|${CSI_START}${CSI_FINAL}`, "g");

// 末尾不完整的序列包括缺少 ST 的 OSC（末尾 ESC 可能是 ESC\ 的开头）和缺少终止字节的 CSI。
const unfinishedAnsiAtEndRegex = new RegExp(
	`(?:${OSC_START}(?:[^\\u0007\\u009C\\u001B]|\\u001B(?!\\\\))*|${CSI_START})$`,
);

// 流式处理时暂留的未完成序列的最大长度，更长的序列按原样处理。
const MAX_PENDING_ANSI_LENGTH = 256;

/**
 * 将流式文本拆分为可立即交给 stripAnsi 的部分和末尾未完成的转义序列。后者应拼到下一块开头。
 */
export function splitIncompleteAnsiSuffix(value: string): { complete: string; pending: string } {
	if (!value.includes("\u001B") && !value.includes("\u009B")) {
		return { complete: value, pending: "" };
	}
	const windowStart = Math.max(0, value.length - MAX_PENDING_ANSI_LENGTH);
	const match = unfinishedAnsiAtEndRegex.exec(value.slice(windowStart));
	if (!match) {
		return { complete: value, pending: "" };
	}
	const splitAt = windowStart + match.index;
	return { complete: value.slice(0, splitAt), pending: value.slice(splitAt) };
}

export function stripAnsi(value: string): string {
	if (typeof value !== "string") {
		throw new TypeError(`Expected a \`string\`, got \`${typeof value}\``);
	}

	// 快速排除不含 ANSI 序列的文本。序列必须以 ESC（7 位）或 CSI（8 位）引导符开头。
	if (!value.includes("\u001B") && !value.includes("\u009B")) {
		return value;
	}

	// 虽然使用全局正则，但 `.replace()` 与 `.exec()`、`.test()` 不同，
	// 会自动重置 `.lastIndex`，手动重置反而会降低性能。
	return value.replace(ansiRegex, "");
}
