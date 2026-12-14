// 根据 TypeBox 1.x 的类型结构（`'~kind'`、`'~optional'`、`'~readonly'`、
// `'~unsafe'`）推断静态类型，无需导入 TypeBox，`Static` 也能用于这类模式的工具参数。
// 只映射常用类型，Intersect、Cyclic、Ref 等其他类型均视为 `unknown`。
// 元组仅按元素模式推断，忽略 `Type.Optional`、`Type.Rest` 和 `Type.Readonly`
// 标记。例如 TypeBox 推断为 `[string?]` 的类型在这里为 `[string]`。工具和 API
// 模式中的定长二元组仍能准确推断。

import type { Static } from "./builders.ts";

/**
 * 根据 `'~kind'` 或 `Type.Unsafe` 声明推断 TypeBox 模式的值类型，
 * 其他类型返回 `unknown`。
 */
export type TypeBoxStatic<S> = S extends { readonly "~kind": infer K }
	? KindStatic<S, K>
	: S extends { readonly "~unsafe": infer T }
		? T
		: unknown;

interface Primitives {
	String: string;
	Number: number;
	Integer: number;
	Boolean: boolean;
	Null: null;
	BigInt: bigint;
	Undefined: undefined;
	Unknown: unknown;
	Any: any;
}

type KindStatic<S, K> = K extends keyof Primitives
	? Primitives[K]
	: K extends "Literal"
		? S extends { readonly const: infer V }
			? V
			: unknown
		: K extends "Array"
			? S extends { readonly items: infer I }
				? Static<I>[]
				: unknown
			: K extends "Object"
				? S extends { readonly properties: infer P }
					? ObjectStatic<P>
					: unknown
				: K extends "Union"
					? S extends { readonly anyOf: readonly (infer B)[] }
						? Static<B>
						: unknown
					: K extends "Record"
						? S extends { readonly patternProperties: infer P }
							? Record<RecordKey<keyof P>, Static<P[keyof P]>>
							: unknown
						: K extends "Enum"
							? S extends { readonly enum: readonly (infer V)[] }
								? V
								: unknown
							: K extends "Tuple"
								? S extends { readonly items: infer I extends readonly unknown[] }
									? { -readonly [N in keyof I]: Static<I[N]> }
									: unknown
								: unknown;

type Optional = { readonly "~optional": true };

type Readonly = { readonly "~readonly": true };

// 与 TypeBox 一致，无属性时为 `object`，带 `'~optional'` 的属性可省略，带
// `'~readonly'` 的属性为只读。
type ObjectStatic<P> = keyof P extends never
	? object
	: Simplify<
			{ -readonly [K in keyof P as P[K] extends Optional | Readonly ? never : K]: Static<P[K]> } & {
				-readonly [K in keyof P as P[K] extends Optional ? (P[K] extends Readonly ? never : K) : never]?: Static<
					P[K]
				>;
			} & {
				readonly [K in keyof P as P[K] extends Readonly ? (P[K] extends Optional ? never : K) : never]: Static<
					P[K]
				>;
			} & {
				readonly [K in keyof P as P[K] extends Optional ? (P[K] extends Readonly ? K : never) : never]?: Static<
					P[K]
				>;
			}
		>;

type Simplify<T> = { [K in keyof T]: T[K] } & {};

// 识别 TypeBox 的整数键和数值键模式，其他模式的键类型均为字符串。
type RecordKey<Pattern> = Pattern extends "^-?(?:0|[1-9][0-9]*)$" | "^-?(?:0|[1-9][0-9]*)(?:\\.[0-9]+)?$"
	? number
	: string;
