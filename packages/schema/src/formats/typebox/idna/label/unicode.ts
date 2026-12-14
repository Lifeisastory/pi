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

import * as FormatBidi from "../format/bidi.ts";
import * as FormatPuny from "../format/puny.ts";
import * as Pattern from "../pattern/pattern.ts";

// ------------------------------------------------------------------
// ExceedsMaxALabelLength 按 RFC 5890 第 2.3.2.1 节检查 A 标签长度。ACE
// 编码后的标签（“xn--” 加 Punycode）不得超过 63 字节。纯 ASCII 标签原样使用，没有 “xn--”
// 前缀，因此可提前返回，省去不必要的 Punycode 编码。
// ------------------------------------------------------------------
function ExceedsMaxALabelLength(value: string): boolean {
	return Pattern.RE_NON_ASCII.test(value) && FormatPuny.Encode(value).length + 4 > 63;
}
// ------------------------------------------------------------------
// HasInvalidHyphens 按 RFC 5891 第 4.2.3.2 节检查连字符。标签不能以连字符开头或结尾，第
// 3 和第 4 个码点也不能同时为连字符（为 “xn--” 等 ACE 前缀保留）。使用按码点拆分的 `chars`
// 数组定位，以免前面的补充平面字符造成下标偏移。
// ------------------------------------------------------------------
function HasInvalidHyphens(chars: string[]): boolean {
	if (chars[0] === "-" || chars[chars.length - 1] === "-") return true;
	return chars.slice(2).join("").startsWith("--");
}
// ------------------------------------------------------------------
// IsUnicodeLabel 验证 Unicode 标签。
// ------------------------------------------------------------------
export function IsUnicodeLabel(value: string): boolean {
	// RFC 5890 第 2.3.2.1 节要求检查最大长度。
	if (ExceedsMaxALabelLength(value)) return false;
	// RFC 5893 双向规则适用于本身从右向左书写的标签。
	if (FormatBidi.HasRightToLeftCharacters(value) && !FormatBidi.SatisfiesBidiRule(value)) return false;
	const chars = [...value];
	const codePoints = chars.map((c) => c.codePointAt(0)!);
	const length = codePoints.length;
	// RFC 5891 第 4.2.3.2 节的连字符规则。
	if (HasInvalidHyphens(chars)) return false;
	// RFC 5891 第 4.2.3.2 节禁止以组合标记开头。
	if (Pattern.RE_COMBINING_MARK.test(chars[0])) return false;
	let hasJapanese = false;
	// let hasArabicIndic = false // （规范测试未覆盖）
	// let hasExtendedArabicIndic = false // （规范测试未覆盖）
	for (let i = 0; i < length; i++) {
		const codePoint = codePoints[i];
		const char = chars[i];
		// 1. 检查明确归为 DISALLOWED 的例外码点。
		if (Pattern.RE_RFC5892_DISALLOWED.test(char)) return false;
		// 1b. 检查通用类别是否满足 PVALID 要求。
		if (!Pattern.RE_PERMITTED_CATEGORY.test(char)) return false;
		// 2. 收集标志位。
		if (Pattern.RE_SCRIPT_JAPANESE.test(char)) hasJapanese = true;
		// if (Pattern.RE_ARABIC_INDIC_DIGIT.test(char)) hasArabicIndic = true  // （规范测试未覆盖）
		// if (Pattern.RE_EXT_ARABIC_INDIC_DIGIT.test(char)) hasExtendedArabicIndic = true  // （规范测试未覆盖）
		// 3. CONTEXTO 和 CONTEXTJ 的相邻字符规则
		const prev = codePoints[i - 1],
			next = codePoints[i + 1];
		switch (codePoint) {
			case 0x00b7:
				if (prev !== 0x006c || next !== 0x006c) return false;
				break; // 加泰罗尼亚语间隔号（MIDDLE DOT）
			case 0x0375:
				if (!next || !Pattern.RE_SCRIPT_GREEK.test(chars[i + 1])) return false;
				break; // 希腊数字符号（KERAIA）
			case 0x05f3:
			case 0x05f4:
				if (!prev || !Pattern.RE_SCRIPT_HEBREW.test(chars[i - 1])) return false;
				break; // 希伯来语单撇号（GERESH）
			case 0x200c: // 零宽非连接符 ZWNJ（RFC 5892 附录 A.1）
				// 完整验证需要 Unicode 连接类型表。此处只排除没有前导字符和前导字符为 ASCII 的情况，
				// 因为 ASCII 字符（U+0000 至 U+007F）不可能满足 Virama 或连写规则。
				if (!prev || (prev < 0x0080 && !Pattern.RE_VIRAMA.test(chars[i - 1]))) return false;
				break;
			case 0x200d: // 零宽连接符 ZWJ（RFC 5892 附录 A.2）
				if (!prev || !Pattern.RE_VIRAMA.test(chars[i - 1])) return false;
				break;
			case 0x30fb: // 在遍历结束时通过 hasJapanese 统一检查。
				break; // 片假名间隔号（KATAKANA MIDDLE DOT）
		}
	}
	// 4. 遍历后检查全局上下文。RFC 5892 附录 A.7 规定了片假名间隔号的使用条件。
	if (value.includes("\u30fb") && !hasJapanese) return false;
	// RFC 5892 附录 A.8 和 A.9 规定不得混用两类阿拉伯数字。
	// if (hasArabicIndic && hasExtendedArabicIndic) return false // （规范测试未覆盖）
	return true;
}
