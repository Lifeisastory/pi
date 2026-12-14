/*--------------------------------------------------------------------------

TypeBox

The MIT License (MIT)

Copyright (c) 2017-2026 Haydn Paterson

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.

---------------------------------------------------------------------------*/

import * as Pattern from "../pattern/pattern.ts";

// ------------------------------------------------------------------
// Punycode 编解码（RFC 3492）
// ------------------------------------------------------------------
const PUNYCODE_BASE = 36;
const PUNYCODE_TMIN = 1;
const PUNYCODE_TMAX = 26;
const PUNYCODE_SKEW = 38;
const PUNYCODE_DAMP = 700;
const PUNYCODE_INITIAL_BIAS = 72;
const PUNYCODE_INITIAL_N = 128;

// ------------------------------------------------------------------
// ThrowDontCare 处理无需区分原因的编码错误。
// ------------------------------------------------------------------
function ThrowDontCare(): never {
	throw null;
}
// ------------------------------------------------------------------
// IsAcePrefixed 判断是否带有 ACE 前缀。
// ------------------------------------------------------------------
export function IsAcePrefixed(value: string): boolean {
	return value.toLowerCase().startsWith("xn--");
}
// ------------------------------------------------------------------
// Adapt 根据上次增量调整偏置。
// ------------------------------------------------------------------
function Adapt(delta: number, numPoints: number, firstTime: boolean): number {
	delta = firstTime ? Math.floor(delta / PUNYCODE_DAMP) : delta >> 1;
	delta += Math.floor(delta / numPoints);
	let k = 0;
	while (delta > ((PUNYCODE_BASE - PUNYCODE_TMIN) * PUNYCODE_TMAX) >> 1) {
		delta = Math.floor(delta / (PUNYCODE_BASE - PUNYCODE_TMIN));
		k += PUNYCODE_BASE;
	}
	return k + Math.floor(((PUNYCODE_BASE - PUNYCODE_TMIN + 1) * delta) / (delta + PUNYCODE_SKEW));
}
// ------------------------------------------------------------------
// Decode 将 Punycode 解码为 Unicode。
// ------------------------------------------------------------------
export function Decode(value: string): string {
	const output: number[] = [];
	let n = PUNYCODE_INITIAL_N;
	let i = 0;
	let bias = PUNYCODE_INITIAL_BIAS;
	const delimIdx = value.lastIndexOf("-");
	if (delimIdx > 0) {
		for (let j = 0; j < delimIdx; j++) {
			const cp = value.charCodeAt(j);
			if (cp >= 128) ThrowDontCare(); // throw new Error('Punycode 无效，分隔符前有非基本字符')
			output.push(cp);
		}
	}
	let inIdx = delimIdx < 0 ? 0 : delimIdx + 1;
	while (inIdx < value.length) {
		const oldi = i;
		let w = 1;
		let k = PUNYCODE_BASE;
		while (true) {
			if (inIdx >= value.length) ThrowDontCare(); // throw new Error('Punycode 无效，输入提前结束')
			const ch = value.charCodeAt(inIdx++);
			let digit: number;
			if (ch >= 0x61 && ch <= 0x7a)
				digit = ch - 0x61; // a-z => 0-25
			else if (ch >= 0x30 && ch <= 0x39)
				digit = ch - 0x30 + 26; // 0-9 => 26-35
			// else if (ch >= 0x41 && ch <= 0x5a) digit = ch - 0x41 // A-Z => 0-25 // （规范测试未覆盖）
			else ThrowDontCare(); // throw new Error('Punycode 无效，数字字符不合法')
			i += digit * w;
			const t = k <= bias ? PUNYCODE_TMIN : k >= bias + PUNYCODE_TMAX ? PUNYCODE_TMAX : k - bias;
			if (digit < t) break;
			w *= PUNYCODE_BASE - t;
			k += PUNYCODE_BASE;
		}
		const outLen = output.length + 1;
		bias = Adapt(i - oldi, outLen, oldi === 0);
		n += Math.floor(i / outLen);
		i %= outLen;
		output.splice(i, 0, n);
		i++;
	}
	return String.fromCodePoint(...output);
}
// ------------------------------------------------------------------
// DigitToChar 将数字映射到编码字符。
// ------------------------------------------------------------------
function DigitToChar(digit: number): string {
	return digit < 26 ? String.fromCharCode(digit + 0x61) : String.fromCharCode(digit - 26 + 0x30);
}
// ------------------------------------------------------------------
// Encode 将 Unicode 字符串编码为 Punycode 载荷，即 ACE 前缀 “xn--” 后的部分。RFC
// 5891 第 4.2.4 节把标签长度限制为 63 个字节，因此需计算 U 标签对应的 A 标签编码长度，
// 单独统计码点无法判断是否超限。
// ------------------------------------------------------------------
const RE_REPLACE_NON_ASCII = new RegExp(Pattern.RE_NON_ASCII.source, "gu");
export function Encode(input: string): string {
	// 提取基本 ASCII 字符并初始化输出数组。
	const basic = input.replace(RE_REPLACE_NON_ASCII, "");
	const basicLength = basic.length;
	const result = basicLength > 0 ? [basic, "-"] : [];
	// 提取 Unicode 码点。
	const codePoints = Array.from(input, (char) => char.codePointAt(0)!);
	let n = PUNYCODE_INITIAL_N;
	let delta = 0;
	let bias = PUNYCODE_INITIAL_BIAS;
	let handledCPCount = basicLength;
	while (handledCPCount < codePoints.length) {
		let m = Infinity;
		for (const cp of codePoints) {
			if (cp >= n && cp < m) m = cp;
		}
		delta += (m - n) * (handledCPCount + 1);
		n = m;
		for (const cp of codePoints) {
			if (cp < n) delta++;
			if (cp === n) {
				let q = delta;
				for (let k = PUNYCODE_BASE; ; k += PUNYCODE_BASE) {
					const t = k <= bias ? PUNYCODE_TMIN : k >= bias + PUNYCODE_TMAX ? PUNYCODE_TMAX : k - bias;
					if (q < t) break;
					const digit = t + ((q - t) % (PUNYCODE_BASE - t));
					result.push(DigitToChar(digit));
					q = Math.floor((q - t) / (PUNYCODE_BASE - t));
				}
				result.push(DigitToChar(q));
				bias = Adapt(delta, handledCPCount + 1, handledCPCount === basicLength);
				delta = 0;
				handledCPCount++;
			}
		}
		delta++;
		n++;
	}
	return result.join("");
}
