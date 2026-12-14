// 模式构造器返回普通的 JSON Schema 对象，类型中记录了它接受的值，因而可用
// `Static<typeof schema>` 推断合法值的 TypeScript 类型。返回的对象可以直接交给
// JSON.stringify 序列化或交给 compile() 编译。

import type { TypeBoxStatic } from "./typebox-static.ts";

declare const STATIC: unique symbol;
declare const OPTIONAL_TYPE: unique symbol;

/** 接受 `T` 类型值的 JSON Schema 对象。标记仅用于类型检查，运行时不会添加字段。 */
export type Schema<T = unknown> = { readonly [keyword: string]: unknown } & { readonly [STATIC]?: T };

// 先用独立分支判断 TypeBox。如果构造器的类型标记回退到 TypeBoxStatic，受构造器模式约束的泛型 S
// 就无法将 Static<S> 解析为约束中对应的类型。
/**
 * `S` 接受的值类型。构造器返回其记录的类型，带 `'~kind'` 或 `'~unsafe'` 的常见 TypeBox
 * 模式返回其静态类型（见 `TypeBoxStatic`），其余返回 `unknown`。
 */
export type Static<S> = S extends { readonly "~kind": unknown } | { readonly "~unsafe": unknown }
	? TypeBoxStatic<S>
	: S extends { readonly [STATIC]?: infer T }
		? unknown extends T
			? unknown
			: T
		: unknown;

/** 所有构造器都接受的注解。注解描述模式，不改变模式允许的值。 */
export interface Annotations<T = unknown> {
	readonly title?: string;
	readonly description?: string;
	readonly examples?: readonly T[];
	readonly deprecated?: boolean;
	/** 供工具和表单参考的默认值。验证时不会填入此值。 */
	readonly default?: T;
}

/** 字符串、数组或字节序列的长度范围。 */
export interface LengthBounds {
	readonly minLength?: number;
	readonly maxLength?: number;
}

/** 字符串，可指定长度范围（按码点计算）、正则表达式和格式。 */
export function str(
	options: Annotations<string> & LengthBounds & { readonly pattern?: string; readonly format?: string } = {},
): Schema<string> {
	return { type: "string", ...options };
}

/** 数值范围。 */
export interface NumberBounds {
	readonly minimum?: number;
	readonly maximum?: number;
	readonly exclusiveMinimum?: number;
	readonly exclusiveMaximum?: number;
	readonly multipleOf?: number;
}

/** 数值，可指定取值范围。 */
export function num(options: Annotations<number> & NumberBounds = {}): Schema<number> {
	return { type: "number", ...options };
}

/** 整数，可指定取值范围。 */
export function int(options: Annotations<number> & NumberBounds = {}): Schema<number> {
	return { type: "integer", ...options };
}

/** bigint 的取值范围，对应 TypeBox 的 `Type.BigInt` 选项。 */
export interface BigintBounds {
	readonly minimum?: bigint;
	readonly maximum?: bigint;
	readonly exclusiveMinimum?: bigint;
	readonly exclusiveMaximum?: bigint;
	readonly multipleOf?: bigint;
}

/**
 * 可限定范围的 bigint，对应 TypeBox 的
 * `Type.BigInt`（`{ type: "bigint" }`）。这项 JSON Schema 扩展用于无需经过
 * JSON 的值，例如从 Parquet 解码出的 64 位整数。
 */
export function bigint(options: Annotations<bigint> & BigintBounds = {}): Schema<bigint> {
	return { type: "bigint", ...options };
}

/** 布尔值。 */
export function bool(options: Annotations<boolean> = {}): Schema<boolean> {
	return { type: "boolean", ...options };
}

/** 仅接受 `null`。 */
export function nul(options: Annotations<null> = {}): Schema<null> {
	return { type: "null", ...options };
}

/** 接受任意值。 */
export function unknown(options: Annotations = {}): Schema<unknown> {
	return { ...options };
}

/** 只接受与 `value` 相同的值，支持字符串、数值、布尔值和 null。 */
export function lit<const V extends string | number | boolean | null>(
	value: V,
	options: Annotations<V> = {},
): Schema<V> {
	return { const: value, ...options };
}

/** 只接受给定值中的一个。 */
export function oneOf<const V extends readonly (string | number | boolean | null)[]>(
	values: V,
	options: Annotations<V[number]> = {},
): Schema<V[number]> {
	return { enum: values, ...options };
}

/**
 * 匹配任一给定模式。对象联合类型若以 `lit()` 属性标记分支（如
 * `{ kind: lit("text"), ... }`），只检查标签选中的分支并报告该分支的错误。
 */
export function union<const S extends readonly Schema[]>(
	schemas: S,
	options: Annotations<Static<S[number]>> = {},
): Schema<Static<S[number]>> {
	return { anyOf: schemas, ...options };
}

/** 接受符合 `schema` 的值或 `null`。 */
export function nullable<T>(schema: Schema<T>, options: Annotations<T | null> = {}): Schema<T | null> {
	return { anyOf: [schema, { type: "null" }], ...options };
}

/** 元素满足 `items` 的数组，可限制长度并要求元素互不重复。 */
export function arr<T>(
	items: Schema<T>,
	options: Annotations<T[]> & {
		readonly minItems?: number;
		readonly maxItems?: number;
		readonly uniqueItems?: boolean;
	} = {},
): Schema<T[]> {
	return { type: "array", items, ...options };
}

/** 定长数组，元素按顺序匹配 `items` 中对应位置的模式。 */
export function tuple<const S extends readonly Schema[]>(
	items: S,
	options: Annotations<{ -readonly [K in keyof S]: Static<S[K]> }> = {},
): Schema<{ -readonly [K in keyof S]: Static<S[K]> }> {
	return { type: "array", prefixItems: items, items: false, minItems: items.length, ...options };
}

/** 键为字符串、值符合 `value` 的对象（记录）。 */
export function map<T>(value: Schema<T>, options: Annotations<Record<string, T>> = {}): Schema<Record<string, T>> {
	return { type: "object", additionalProperties: value, ...options };
}

/**
 * 把 `schema` 标记为接受 `T`，用于构造器无法表达的类型，例如已在其他位置检查的类型或外部模式。原样返回模式，
 * 不检查它接受的值是否符合 `T`。
 */
export function unsafe<T>(schema: Schema = {}): Schema<T> {
	// 标记只存在于类型层面，此构造器专门用于作出这一类型断言。
	return schema as Schema<T>;
}

/**
 * 递归模式可以包含自身，例如树的子节点也是树。`build` 收到指向其返回模式的引用。TypeScript
 * 无法从构造器推断递归类型，需显式给出 `T`，如
 * `recursive<Tree>("Tree", (tree) => obj({ name: str(), children: arr(tree) }))`。
 *
 * `id` 同时用作模式的 `$id` 和引用目标，在同一模式的所有递归定义中必须唯一。此构造器与 TypeBox 的
 * `Type.Cyclic` 加 `Type.Ref` 接受相同的值。发布的 JSON 在模式上直接声明 `$id`，省去
 * `$defs` 和根 `$ref`。文件树等递归类型只需手写一次。
 */
export function recursive<T>(id: string, build: (self: Schema<T>) => Schema<T>): Schema<T> {
	return { ...build({ $ref: id }), $id: id };
}

/** Uint8Array，可指定长度范围。这项 JSON Schema 扩展适用于无需经过 JSON 的值。 */
export function bytes(options: Annotations<Uint8Array> & LengthBounds = {}): Schema<Uint8Array> {
	return { type: "bytes", ...options };
}

/**
 * obj() 的可选属性。例如 `{ name: opt(str()) }` 允许省略 `name`
 * 或将其设为 undefined。
 */
export class Optional<S extends Schema = Schema> {
	declare readonly [OPTIONAL_TYPE]?: S;
	readonly schema: S;

	constructor(schema: S) {
		this.schema = schema;
	}
}

/** 将 obj() 的一个属性标为可选。 */
export function opt<S extends Schema>(schema: S): Optional<S> {
	return new Optional(schema);
}

/** obj() 的属性定义，每个属性名对应一个模式或用 opt() 包装的模式。 */
export type Properties = { readonly [name: string]: Schema | Optional };

/** obj() 构造的模式所接受的值类型。 */
export type StaticObject<P extends Properties> = Simplify<
	{ -readonly [K in keyof P as P[K] extends Optional ? never : K]: Static<P[K]> } & {
		-readonly [K in keyof P as P[K] extends Optional ? K : never]?: P[K] extends Optional<infer S>
			? Static<S>
			: never;
	}
>;

type Simplify<T> = { [K in keyof T]: T[K] } & {};

/**
 * 默认只允许指定的属性，除 opt() 标记的属性外均为必填。设为 `open: true` 可允许其他属性，便于兼容外部工具模式。
 */
export function obj<const P extends Properties>(
	properties: P,
	options: Annotations<StaticObject<P>> & { readonly open?: boolean } = {},
): Schema<StaticObject<P>> {
	const { open, ...annotations } = options;
	const props: Record<string, Schema> = {};
	const required: string[] = [];
	for (const [name, property] of Object.entries(properties)) {
		if (property instanceof Optional) props[name] = property.schema;
		else {
			props[name] = property;
			required.push(name);
		}
	}
	return {
		type: "object",
		properties: props,
		...(required.length > 0 ? { required } : {}),
		...(open === true ? {} : { additionalProperties: false }),
		...annotations,
	};
}
