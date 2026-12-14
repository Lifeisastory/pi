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

import * as FormatPuny from "../format/puny.ts";
import * as Pattern from "../pattern/pattern.ts";
import * as LabelUnicode from "./unicode.ts";

// ------------------------------------------------------------------
// IsPunyLabel 验证经 Punycode 编码的标签。
// ------------------------------------------------------------------
export function IsPunyLabel(value: string): boolean {
	if (!FormatPuny.IsAcePrefixed(value)) return false;
	try {
		const body = value.slice(4).toLowerCase();
		// 载荷仅含连字符或以分隔符开头（如 “-9uc”）时，分隔符前没有基本 ASCII 字符，格式无效。
		if (body.lastIndexOf("-") === 0) return false;
		const decoded = FormatPuny.Decode(body);
		// RFC 5890 第 2.3.2.1 节要求 U 标签至少含一个非 ASCII 字符。任何非 ASCII 码点都至少有一个
		// UTF-16 码元不小于 0x80（包括代理码元），故可直接检查码元，无需解码码点或分配字符数组。
		if (!Pattern.RE_NON_ASCII.test(decoded)) return false;
		return LabelUnicode.IsUnicodeLabel(decoded);
	} catch {
		return false;
	}
}
