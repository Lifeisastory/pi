/**
 * 移除字符串中未配对的 Unicode 代理码元。
 * 高位代理码元（0xD800–0xDBFF）缺少低位代理码元（0xDC00–0xDFFF）或反之时，许多提供商会在 JSON 序列化阶段报错。
 * 合法的表情字符和其他基本多文种平面以外的字符使用完整代理对，因此不受影响。
 * @param text 待清理文本
 * @returns 移除未配对代理码元后的文本。
 *
 * @example
 * // 保留由完整代理对表示的合法字符
 * sanitizeSurrogates("Hello 🙈 World") // => "Hello 🙈 World"
 *
 * // 移除未配对的高位代理码元
 * const unpaired = String.fromCharCode(0xD83D); // 缺少低位代理码元
 * sanitizeSurrogates(`Text ${unpaired} here`) // => "Text  here"
 */
export function sanitizeSurrogates(text: string): string {
	// 移除后面缺少低位代理的高位代理（0xD800–0xDBFF），以及前面缺少高位代理的低位代理（0xDC00–0xDFFF）。
	return text.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "");
}
