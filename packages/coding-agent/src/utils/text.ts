/** 将开头的 UTF-8 字节顺序标记与已解码文本分离。 */
export function splitBom(content: string): { bom: string; text: string } {
	return content.startsWith("\uFEFF") ? { bom: "\uFEFF", text: content.slice(1) } : { bom: "", text: content };
}

/** 移除已解码文本开头的 UTF-8 字节顺序标记。 */
export function stripBom(content: string): string {
	return splitBom(content).text;
}

export function replaceControlCharacters(str: string): string {
	return str.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ");
}
