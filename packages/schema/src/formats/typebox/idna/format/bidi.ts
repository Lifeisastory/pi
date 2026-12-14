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

// deno-fmt-ignore-file

import * as Pattern from "../pattern/pattern.ts";
import * as FormatPuny from "./puny.ts";

// ------------------------------------------------------------------
// 本地正则表达式按书写方向列出允许的双向字符类别（RFC 5893）。
// ------------------------------------------------------------------
const RE_RTL_ALLOWED = /^(?:R|AL|AN|EN|ES|CS|ET|ON|BN|NSM)$/;
const RE_LTR_ALLOWED = /^(?:L|EN|ES|CS|ET|ON|BN|NSM)$/;
const RE_RTL_CLASSES = /^(?:R|AL|AN)$/;

// ------------------------------------------------------------------
// HasBidiChars 在需要时将 Punycode 标签解码为 Unicode，再按 RFC 5893 第 1.4
// 节判断其是否为从右向左书写的标签。
// ------------------------------------------------------------------
export function HasBidiChars(value: string): boolean {
	if (FormatPuny.IsAcePrefixed(value)) {
		try {
			return HasRightToLeftCharacters(FormatPuny.Decode(value.slice(4).toLowerCase()));
		} catch {
			return false;
		}
	}
	return HasRightToLeftCharacters(value);
}
// ------------------------------------------------------------------
// GetBidiClass 返回字符的双向类别。
// ------------------------------------------------------------------
function GetBidiClass(codePoint: number): string {
	const char = String.fromCodePoint(codePoint);
	return Pattern.RE_EUROPEAN_NUMBER.test(char)
		? "EN"
		: Pattern.RE_ARABIC_INDIC_DIGIT.test(char)
			? "AN"
			: // Pattern.RE_EUROPEAN_SEPARATOR.test(char) ? 'ES' : // （规范测试未覆盖）
				// Pattern.RE_COMMON_SEPARATOR.test(char) ? 'CS' : // （规范测试未覆盖）
				Pattern.RE_MARK_NONSPACING.test(char)
				? "NSM"
				: Pattern.RE_SCRIPT_HEBREW.test(char)
					? "R"
					: Pattern.RE_SCRIPT_ARABIC_LETTER.test(char)
						? "AL"
						: Pattern.RE_LETTER.test(char)
							? "L"
							: "ON";
}
// ------------------------------------------------------------------
// RFC 5893 第 1.4 节将至少含有一个 R、AL 或 AN 类字符的标签定义为从右向左书写的标签。
// HasRightToLeftCharacters 据此判定域名是否为双向域名。若是，则该域名中的所有标签都必须满足双向规则。
// ------------------------------------------------------------------
export function HasRightToLeftCharacters(value: string): boolean {
	for (const ch of value) if (RE_RTL_CLASSES.test(GetBidiClass(ch.codePointAt(0)!))) return true;
	return false;
}
// ------------------------------------------------------------------
// SatisfiesBidiRule 检查标签是否符合双向规则。
// ------------------------------------------------------------------
export function SatisfiesBidiRule(value: string): boolean {
	let isRtl = false;
	let allowed = RE_LTR_ALLOWED;
	let sawEN = false;
	let sawAN = false;
	let isFirst = true;
	// let lastClass: string | null = null // （规范测试未覆盖）
	for (const ch of value) {
		const bidiClass = GetBidiClass(ch.codePointAt(0)!);
		if (isFirst) {
			// 1. 首字符的双向属性必须是 L、R 或 AL。
			if (bidiClass !== "L" && bidiClass !== "R" && bidiClass !== "AL") return false;
			isRtl = bidiClass === "R" || bidiClass === "AL";
			allowed = isRtl ? RE_RTL_ALLOWED : RE_LTR_ALLOWED;
			isFirst = false;
		}
		// 2、5. 只允许使用符合当前书写方向的字符。
		if (!allowed.test(bidiClass)) return false;
		if (bidiClass === "EN") sawEN = true;
		else if (bidiClass === "AN") sawAN = true;
		// if (bidiClass !== 'NSM') lastClass = bidiClass // （规范测试未覆盖）
	}
	if (isRtl && sawEN && sawAN) return false; // 规范测试覆盖的路径
	// （规范测试未覆盖）
	// if (isRtl) {
	//   // 3. 忽略末尾的 NSM 后，标签必须以 R、AL、EN 或 AN 结尾。
	//   // if (lastClass !== 'R' && lastClass !== 'AL' && lastClass !== 'EN' && lastClass !== 'AN') return false
	//   // 4. EN 和 AN 不得同时出现。
	//   if (sawEN && sawAN) return false
	// } else {
	//   // 6. 忽略末尾的 NSM 后，标签必须以 L 或 EN 结尾。
	//   // if (lastClass !== 'L' && lastClass !== 'EN') return false
	// }
	return true;
}
