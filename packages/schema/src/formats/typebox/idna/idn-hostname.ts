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

import * as FormatBidi from "./format/bidi.ts";
import * as LabelPuny from "./label/puny.ts";
import * as LabelUnicode from "./label/unicode.ts";

// ------------------------------------------------------------------
// IsLabel 验证域名中的单个标签。
// ------------------------------------------------------------------
function IsValidLabelLength(value: string): boolean {
	return value.length > 0 && value.length <= 63;
}
function IsLabel(value: string): boolean {
	return IsValidLabelLength(value) && (LabelPuny.IsPunyLabel(value) || LabelUnicode.IsUnicodeLabel(value));
}
// ------------------------------------------------------------------
// NormalizeHostname 在验证标签前规范化主机名。先将全角码点映射为对应的 ASCII 字符（如将
// U+FF41 “ａ” 映射为 “a”），再通过 NFC 规范化等价的码点序列以便比较。还会移除 IDNA 映射忽略的码点，
// 将各种句点统一为 ASCII “.” 以便拆分标签。
// ------------------------------------------------------------------
function NormalizeHostname(value: string): string {
	return (
		value
			.replace(/[\uff01-\uff5e]/g, (char) => String.fromCharCode(char.charCodeAt(0) - 0xfee0)) // RE_FULLWIDTH_MAPPING 匹配需要转换的全角字符。
			.normalize("NFC")
			// biome-ignore lint/suspicious/noMisleadingCharacterClass: 此处刻意使用 u 标志，逐个移除集合中的码点。
			.replace(/[\u00ad\u034f\u180b-\u180d\u200b\ufe00-\ufe0f\u{e0100}-\u{e01ef}]/gu, "") // RE_IGNORED_MAPPING 匹配 IDNA 映射时忽略的字符。
			.replace(/[\u002E\u3002\uFF0E\uFF61]/g, ".")
	); // RE_FULL_STOP_MAPPING 匹配句点的不同写法。
}
// ------------------------------------------------------------------
// IsIdnHostname 验证国际化主机名。
// ------------------------------------------------------------------
export function IsIdnHostname(value: string): boolean {
	if (value.length === 0 || value.includes(" ")) return false;
	const normalized = NormalizeHostname(value);
	if (normalized.length > 253) return false;
	const labels = normalized.split(".");
	const hasBidiChars = labels.some((label) => FormatBidi.HasBidiChars(label));
	return labels.every((label) => IsLabel(label) && (!hasBidiChars || FormatBidi.SatisfiesBidiRule(label)));
}
