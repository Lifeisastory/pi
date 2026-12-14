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

// deno-lint-ignore-file no-control-regex

const IpvFutureMatchMaxLength = 2048;
const IpvFutureMatch = /\[[vV][0-9a-fA-F]+\.[^\]]+\]/; // 由 IpvFutureMatchMaxLength 限制输入长度。
const InvalidIriChars = /[\x00-\x20<>^`{|}\\]/;
const InvalidPercentEncoding = /%(?![0-9a-fA-F]{2})/;

// ------------------------------------------------------------------
// NarrowIpvFuture 把 IPvFuture 地址临时替换为标准 IPv6 回环地址 [::1]。RFC
// 3987 允许 IPvFuture 字面量，但原生 URL.canParse 按 WHATWG 标准会拒绝它。
// 长字符串上的正则替换开销较高，因此仅在输入长度低于阈值时执行。（review-optimization）
// ------------------------------------------------------------------
function NarrowIpvFuture(value: string): string {
	return value.length < IpvFutureMatchMaxLength ? value.replace(IpvFutureMatch, "[::1]") : value;
}
/**
 * 判断值是否为有效的国际化资源标识符（IRI）。
 * @specification https://datatracker.ietf.org/doc/html/rfc3987
 */
export function IsIri(value: string): boolean {
	// 1. 拒绝含有未编码空白或非法控制字符的字符串。
	if (InvalidIriChars.test(value)) return false;
	// 2. 拒绝格式错误的百分号编码三元组。
	if (InvalidPercentEncoding.test(value)) return false;
	// 3. 先处理 IPvFuture 特例，再交给原生 URL 解析器。
	return URL.canParse(NarrowIpvFuture(value));
}
