import type { Schema } from "@earendil-works/pi-schema";

/**
 * 创建形如 `{ type: "string", enum: [...] }` 的字符串枚举模式，兼容 Google API 及其他不支持 anyOf 和 const 组合的提供商。
 *
 * @example
 * const OperationSchema = StringEnum(["add", "subtract", "multiply", "divide"], {
 *   description: "要执行的运算"
 * });
 *
 * type Operation = Static<typeof OperationSchema>; // "add" | "subtract" | "multiply" | "divide" (Static 来自 @earendil-works/pi-schema)
 */
export function StringEnum<T extends readonly string[]>(
	values: T,
	options?: { description?: string; default?: T[number] },
): Schema<T[number]> {
	return {
		type: "string",
		enum: values,
		...(options?.description && { description: options.description }),
		...(options?.default && { default: options.default }),
	};
}
