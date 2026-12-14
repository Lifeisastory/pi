// 类型转换在验证前处理模型工具调用参数、表单和查询字符串等弱类型输入，尽量得到模式期望的值。只有指定
// `{ coerce: true }` 的验证器才提供转换能力。首次调用 coerce() 或 parse()
// 时才构建转换器，check() 不会调用它。
//
// 按顺序执行三轮处理。
// 1. 清理可选属性。若该属性为 null 且模式拒绝 null，就将其删除，效果与省略相同。
// 2. 应用移植自 TypeBox 1.3.27 的 Value.Convert（MIT）的规则。按 JSON Schema
// 结构选择规则，包括 `$ref`、`const`、`enum`、`anyOf`/`oneOf`、`allOf`、
// `type`、`items`/`prefixItems` 和
// `properties`/`patternProperties`，无需 TypeBox 的类型标记。例如字符串模式将
// null 转为 "null"，整数模式将 "3.5" 转为 3，数组模式把单值包装为单元素数组，
// 联合类型采用第一个转换后通过检查的分支。
// 3. 参照 Ajv 的 `coerceTypes`，按 `type`（含类型数组）转换基本类型，处理第二轮未覆盖的情况，
// 例如 `["integer", "null"]` 或将空字符串转为 null。无法转换的值保持原样，交给后续检查报告错误。
//
// 三轮都采用写时复制。对象或数组仅在成员变化时才复制，未变的值沿用原引用，输入始终保持不变。
// 三轮都先处理 `properties`，再处理 `patternProperties`，两者均未覆盖的键才交给
// `additionalProperties`。元组按 `prefixItems`（或草案 7 的 `items`
// 数组）处理，剩余项按 `items` 处理。草案 7 的 `additionalItems` 不参与转换。

import type { Compiler } from "./compiler.ts";
import { isSchemaObject } from "./resolver.ts";
import { sharedRegex } from "./shared.ts";
import type { SchemaObject } from "./types.ts";

/** 为一个已编译的模式转换输入值。 */
export class Coercer {
	private readonly c: Compiler;
	private readonly schema: unknown;
	/**
	 * 第二轮转换的重入栈，记录正在处理的（模式节点，值）对。只有跟随 `$ref` 或将单值包装成数组时，
	 * 才可能再次用同一值进入同一节点，模式通过共享 JS 对象成环时也一样。递归模式若没有分支接受某个值，就可能无限转换。
	 * 已在栈中的组合直接保留原值，基本类型按值比较，对象按引用比较。只有这两个重入点需要入栈，其他模式无需承担栈操作的开销。
	 */
	private readonly entered: unknown[] = [];
	/** 本次 coerce() 提前终止重入的次数。若计算期间发生过这种中断，则不缓存该结果。 */
	private cuts = 0;
	/**
	 * 在一次 coerce() 调用中按（节点，值）缓存 `$ref` 目标的转换结果。
	 * 递归联合类型的各分支可能都转换相同的子节点并全部失败，若重复计算，开销会随深度呈指数增长。
	 */
	private memo: Map<object, Map<unknown, unknown>> | undefined = undefined;

	constructor(compiler: Compiler, schema: unknown) {
		this.c = compiler;
		this.schema = schema;
	}

	/** 转换 `value`，仅复制发生变化的路径。没有变化时直接返回 `value`。 */
	coerce(value: unknown): unknown {
		const base = this.c.r.rootBase;
		const withoutNulls = this.dropOptionalNulls(value, this.schema, base);
		return this.coerceTypes(this.convertOnly(withoutNulls), this.schema, base);
	}

	/** 仅执行第二轮，即 TypeBox 的 `Value.Convert` 规则，供 TypeBox 一致性测试调用。 */
	convertOnly(value: unknown): unknown {
		try {
			return this.convert(this.schema, this.c.r.rootBase, value);
		} finally {
			this.memo = undefined;
			this.cuts = 0;
		}
	}

	/** 在重入点按 `node` 转换 `value`。若正在处理这一组合，就保留原值。 */
	private reenter(node: object, base: string, value: unknown, memoize: boolean): unknown {
		const entered = this.entered;
		for (let i = 0; i < entered.length; i += 2) {
			if (entered[i] === node && Object.is(entered[i + 1], value)) {
				this.cuts++;
				return value;
			}
		}
		const memo = memoize ? this.memo?.get(node) : undefined;
		if (memo?.has(value)) return memo.get(value);
		const cuts = this.cuts;
		entered.push(node, value);
		let result: unknown;
		try {
			result = this.convert(node, base, value);
		} finally {
			entered.length -= 2;
		}
		if (memoize && this.cuts === cuts) {
			this.memo ??= new Map();
			let values = this.memo.get(node);
			if (values === undefined) {
				values = new Map();
				this.memo.set(node, values);
			}
			values.set(value, result);
		}
		return result;
	}

	/** 判断 `value` 是否通过模式 `node` 的检查。`node` 无法编译时返回 undefined。 */
	private passes(node: unknown, base: string, value: unknown): boolean | undefined {
		try {
			return this.c.check(node, this.baseOf(node, base))(value);
		} catch {
			return undefined;
		}
	}

	private baseOf(node: unknown, base: string): string {
		return isSchemaObject(node) ? this.c.r.baseFor(node, base) : base;
	}

	// ---------------------------------------------------------------------------------------------------------------
	// 第一轮，清理可选属性中的 null
	// ---------------------------------------------------------------------------------------------------------------

	private dropOptionalNulls(value: unknown, schema: unknown, base: string): unknown {
		if (!isSchemaObject(schema)) return value;
		const b = this.baseOf(schema, base);
		if (Array.isArray(value)) {
			return mapItems(value, (item, i) => {
				const itemSchema = itemSchemaAt(schema, i);
				return itemSchema === undefined ? item : this.dropOptionalNulls(item, itemSchema, b);
			});
		}
		if (!isPlainObject(value)) return value;
		const properties = isSchemaObject(schema.properties) ? schema.properties : {};
		const patterns = isSchemaObject(schema.patternProperties)
			? Object.entries(schema.patternProperties).map(([pattern, item]) => [sharedRegex(pattern), item] as const)
			: [];
		const additional = isSchemaObject(schema.additionalProperties) ? schema.additionalProperties : undefined;
		if (patterns.length === 0 && additional === undefined && !isSchemaObject(schema.properties)) return value;
		const required = new Set(Array.isArray(schema.required) ? schema.required : []);
		let out: Record<string, unknown> | undefined;
		const set = (key: string, next: unknown) => {
			if (next === (out ?? value)[key]) return;
			out ??= { ...value };
			out[key] = next;
		};
		for (const [key, property] of Object.entries(properties)) {
			if (!Object.hasOwn(value, key)) continue;
			const isRef = isSchemaObject(property) && typeof property.$ref === "string";
			if (value[key] === null && !required.has(key) && !isRef && this.passes(property, b, null) === false) {
				out ??= { ...value };
				delete out[key];
				continue;
			}
			set(key, this.dropOptionalNulls(value[key], property, b));
		}
		// 正则属性和额外属性的值也可能含有需要清理的可选属性，但对应的键本身不属于可选属性，必须保留。
		if (patterns.length > 0 || additional !== undefined) {
			for (const key of Object.keys(value)) {
				let matched = Object.hasOwn(properties, key);
				for (const [pattern, item] of patterns) {
					if (!pattern.test(key)) continue;
					matched = true;
					set(key, this.dropOptionalNulls((out ?? value)[key], item, b));
				}
				if (!matched && additional !== undefined) set(key, this.dropOptionalNulls(value[key], additional, b));
			}
		}
		return out ?? value;
	}

	// ---------------------------------------------------------------------------------------------------------------
	// 第二轮，应用 TypeBox 的转换规则
	// ---------------------------------------------------------------------------------------------------------------

	/** 沿引用进入目标节点时启用递归保护。解析失败则保留输入，交给后续验证报告错误。 */
	private convert(node: unknown, base: string, value: unknown): unknown {
		if (!isSchemaObject(node)) return value;
		const b = this.baseOf(node, base);
		if (typeof node.$ref === "string") {
			let target: { node: unknown; base: string };
			try {
				target = this.c.r.resolve(node.$ref, b);
			} catch {
				return value;
			}
			return isSchemaObject(target.node) ? this.reenter(target.node, target.base, value, true) : value;
		}
		return this.convertNode(node, b, value);
	}

	/** 按 `const`、`enum`、联合类型、`allOf`、`type` 的顺序，为当前模式节点应用首个适用的转换规则。 */
	private convertNode(node: SchemaObject, b: string, value: unknown): unknown {
		if (Object.hasOwn(node, "const")) return convertLiteral(node.const, value);
		if (Array.isArray(node.enum)) return this.convertEnum(node, node.enum, b, value);
		// 普通 JSON Schema 的联合或交叉类型节点还可以声明成员，处理完分支后再转换这些成员。TypeBox 不会生成这种结构。
		if (Array.isArray(node.anyOf)) return this.convertUnion(node, node.anyOf, b, value);
		if (Array.isArray(node.oneOf)) return this.convertUnion(node, node.oneOf, b, value);
		if (Array.isArray(node.allOf)) {
			let next = value;
			for (const member of node.allOf) next = this.convert(member, b, next);
			return this.convertMembers(node, b, next);
		}
		switch (node.type) {
			case "string":
				return orValue(tryString(value), value);
			case "number":
				return orValue(tryNumber(value), value);
			case "integer": {
				const result = tryNumber(value);
				return result === undefined ? value : Math.trunc(result.value);
			}
			case "boolean":
				return orValue(tryBoolean(value), value);
			case "null":
				return orValue(tryNull(value), value);
			case "bigint":
				return orValue(tryBigInt(value), value);
			case "undefined":
				return orValue(tryUndefined(value), value);
			case "array":
				return this.convertArray(node, b, value);
			case "object":
				return this.convertObject(node, b, value);
			case undefined:
				if (node.properties !== undefined || node.patternProperties !== undefined) {
					return this.convertObject(node, b, value);
				}
				if (node.items !== undefined || node.prefixItems !== undefined) return this.convertArray(node, b, value);
				return value;
			default:
				return value;
		}
	}

	/** 枚举等价于枚举成员的联合。输入已是成员时保持原值，否则采用首个能由输入转换得到的成员。 */
	private convertEnum(node: SchemaObject, values: readonly unknown[], base: string, value: unknown): unknown {
		if (values.some((member) => member === value)) return value;
		for (const member of values) {
			const candidate = convertLiteral(member, value);
			if (candidate !== value && this.passes(node, base, candidate) === true) return candidate;
		}
		return value;
	}

	/**
	 * 任一分支已接受原值时直接保留，否则按顺序转换分支，直到整个联合类型接受某个候选值。这样无需进入后续的递归分支。普通
	 * JSON Schema 的节点还可能声明成员（TypeBox 不会），要先对每个候选值转换这些成员再检查，
	 * 避免因同级属性尚未转换而错误排除分支。
	 */
	private convertUnion(node: SchemaObject, branches: readonly unknown[], base: string, value: unknown): unknown {
		if (branches.some((branch) => this.passes(branch, base, value) === true))
			return this.convertMembers(node, base, value);
		for (const branch of branches) {
			const candidate = this.convertMembers(node, base, this.convert(branch, base, value));
			if (this.passes(node, base, candidate) === true) return candidate;
		}
		return this.convertMembers(node, base, value);
	}

	/** 转换联合或交叉类型节点上声明的对象成员（如果有）。 */
	private convertMembers(node: SchemaObject, base: string, value: unknown): unknown {
		const declares =
			node.properties !== undefined ||
			node.patternProperties !== undefined ||
			node.additionalProperties !== undefined;
		return declares ? this.convertObject(node, base, value) : value;
	}

	private convertArray(node: SchemaObject, base: string, value: unknown): unknown {
		const prefix = Array.isArray(node.items)
			? node.items
			: Array.isArray(node.prefixItems)
				? node.prefixItems
				: undefined;
		if (prefix !== undefined) {
			// 元组只转换已有元素，不把单值包装成数组。
			if (!Array.isArray(value)) return value;
			const rest = Array.isArray(node.items) ? undefined : node.items;
			return mapItems(value, (item, i) => {
				const schema = i < prefix.length ? prefix[i] : rest;
				return schema === undefined ? item : this.convert(schema, base, item);
			});
		}
		if (Array.isArray(value)) {
			return node.items === undefined ? value : mapItems(value, (item) => this.convert(node.items, base, item));
		}
		// 包装后的单值还要以原值进入元素模式，因此这里也是重入点。
		const item = node.items;
		return [isSchemaObject(item) ? this.reenter(item, base, value, false) : value];
	}

	private convertObject(node: SchemaObject, base: string, value: unknown): unknown {
		if (!isPlainObject(value)) return value;
		const properties = isSchemaObject(node.properties) ? node.properties : {};
		const patterns = isSchemaObject(node.patternProperties)
			? Object.entries(node.patternProperties).map(([pattern, schema]) => [sharedRegex(pattern), schema] as const)
			: [];
		const additional = isSchemaObject(node.additionalProperties) ? node.additionalProperties : undefined;
		let out: Record<string, unknown> | undefined;
		for (const key of Object.keys(value)) {
			// 值为 undefined 的属性视为缺失。
			if (value[key] === undefined) continue;
			let next: unknown = value[key];
			let matched = Object.hasOwn(properties, key);
			if (matched) next = this.convert(properties[key], base, next);
			for (const [pattern, schema] of patterns) {
				if (!pattern.test(key)) continue;
				matched = true;
				next = this.convert(schema, base, next);
			}
			if (!matched && additional !== undefined) next = this.convert(additional, base, next);
			if (next !== value[key]) {
				out ??= { ...value };
				out[key] = next;
			}
		}
		return out ?? value;
	}

	// ---------------------------------------------------------------------------------------------------------------
	// 第三轮，按类型转换基本类型值
	// ---------------------------------------------------------------------------------------------------------------

	private coerceTypes(value: unknown, schema: unknown, base: string): unknown {
		if (!isSchemaObject(schema)) return value;
		const b = this.baseOf(schema, base);
		let next = value;
		if (Array.isArray(schema.allOf)) for (const member of schema.allOf) next = this.coerceTypes(next, member, b);
		if (Array.isArray(schema.anyOf)) next = this.coerceUnion(next, schema.anyOf, b);
		if (Array.isArray(schema.oneOf)) next = this.coerceUnion(next, schema.oneOf, b);
		const types = typesOf(schema);
		const matchesUnionMember = types.length > 1 && types.some((type) => matchesType(next, type));
		if (types.length > 0 && !matchesUnionMember) {
			for (const type of types) {
				const candidate = coercePrimitive(next, type);
				if (candidate !== next) {
					next = candidate;
					break;
				}
			}
		}
		if (types.includes("object") && isPlainObject(next)) next = this.coerceProperties(next, schema, b);
		if (types.includes("array") && Array.isArray(next)) next = this.coerceItems(next, schema, b);
		return next;
	}

	private coerceUnion(value: unknown, branches: readonly unknown[], base: string): unknown {
		for (const branch of branches) if (this.passes(branch, base, value) === true) return value;
		for (const branch of branches) {
			const coerced = this.coerceTypes(value, branch, base);
			if (this.passes(branch, base, coerced) === true) return coerced;
		}
		return value;
	}

	private coerceProperties(
		value: Record<string, unknown>,
		schema: SchemaObject,
		base: string,
	): Record<string, unknown> {
		const properties = isSchemaObject(schema.properties) ? schema.properties : {};
		const patterns = isSchemaObject(schema.patternProperties)
			? Object.entries(schema.patternProperties).map(([pattern, item]) => [sharedRegex(pattern), item] as const)
			: [];
		const additional = isSchemaObject(schema.additionalProperties) ? schema.additionalProperties : undefined;
		let out: Record<string, unknown> | undefined;
		const set = (key: string, next: unknown) => {
			if (next === (out ?? value)[key]) return;
			out ??= { ...value };
			out[key] = next;
		};
		for (const [key, property] of Object.entries(properties)) {
			if (key in value) set(key, this.coerceTypes(value[key], property, base));
		}
		for (const key of Object.keys(value)) {
			let matched = Object.hasOwn(properties, key);
			for (const [pattern, item] of patterns) {
				if (!pattern.test(key)) continue;
				matched = true;
				set(key, this.coerceTypes((out ?? value)[key], item, base));
			}
			if (!matched && additional !== undefined) set(key, this.coerceTypes(value[key], additional, base));
		}
		return out ?? value;
	}

	private coerceItems(value: unknown[], schema: SchemaObject, base: string): unknown[] {
		return mapItems(value, (item, i) => {
			const itemSchema = itemSchemaAt(schema, i);
			return isSchemaObject(itemSchema) ? this.coerceTypes(item, itemSchema, base) : item;
		});
	}
}

/**
 * 返回数组第 `index` 项适用的模式。元组前缀使用 `prefixItems` 或草案 7 的 `items` 数组，
 * `prefixItems` 之后的项使用 `items`。普通数组的每一项都使用 `items`。
 * 无适用模式时返回 undefined。
 */
function itemSchemaAt(schema: SchemaObject, index: number): unknown {
	if (Array.isArray(schema.items)) return schema.items[index];
	if (Array.isArray(schema.prefixItems) && index < schema.prefixItems.length) return schema.prefixItems[index];
	return schema.items;
}

/** 用 `map` 逐项转换 `items`，所有项都保持不变时返回原数组。 */
function mapItems(items: unknown[], map: (item: unknown, index: number) => unknown): unknown[] {
	let out: unknown[] | undefined;
	for (let i = 0; i < items.length; i++) {
		const next = map(items[i], i);
		if (next === items[i]) continue;
		out ??= items.slice();
		out[i] = next;
	}
	return out ?? items;
}

// -------------------------------------------------------------------------------------------------------------------
// TypeBox 的单值转换（1.3.27 的 value/convert/try），无转换结果时返回 undefined
// -------------------------------------------------------------------------------------------------------------------

type Converted<T> = { readonly value: T } | undefined;

function orValue(result: Converted<unknown>, value: unknown): unknown {
	return result === undefined ? value : result.value;
}

/** 仅当其他类型的输入可准确转成目标字面量时，才采用该字面量（`const` 或枚举成员）。 */
function convertLiteral(literal: unknown, value: unknown): unknown {
	if (literal === value) return value;
	const result =
		typeof literal === "string"
			? tryString(value)
			: typeof literal === "number"
				? tryNumber(value)
				: typeof literal === "boolean"
					? tryBoolean(value)
					: typeof literal === "bigint"
						? tryBigInt(value)
						: undefined;
	return result !== undefined && result.value === literal ? result.value : value;
}

function tryString(value: unknown): Converted<string> {
	if (typeof value === "bigint" || typeof value === "boolean" || isFiniteNumber(value))
		return { value: String(value) };
	if (value === null) return { value: "null" };
	if (typeof value === "string") return { value };
	if (value === undefined) return { value: "" };
	return undefined;
}

const MAX_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);
const MIN_BIGINT = BigInt(Number.MIN_SAFE_INTEGER);

function tryNumber(value: unknown): Converted<number> {
	if (typeof value === "bigint")
		return value <= MAX_BIGINT && value >= MIN_BIGINT ? { value: Number(value) } : undefined;
	if (typeof value === "boolean") return { value: value ? 1 : 0 };
	if (isFiniteNumber(value)) return { value };
	if (value === null || value === undefined) return { value: 0 };
	if (typeof value !== "string") return undefined;
	const coerced = +value;
	if (Number.isFinite(coerced)) return { value: coerced };
	const lowercase = value.toLowerCase();
	if (lowercase === "false") return { value: 0 };
	if (lowercase === "true") return { value: 1 };
	const big = bigIntOfString(value);
	return big !== undefined && big <= MAX_BIGINT && big >= MIN_BIGINT ? { value: Number(big) } : undefined;
}

/**
 * TypeBox 的字符串 TryBigInt 规则，支持 `12n`、`12.5`（截断）和 `12`。从
 * tryNumber 进入时不会遇到 true 和 false。
 */
function bigIntOfString(value: string): bigint | undefined {
	if (/^-?(0|[1-9]\d*)n$/.test(value)) return BigInt(value.slice(0, -1));
	if (/^-?(0|[1-9]\d*)\.\d+$/.test(value)) return BigInt(value.split(".")[0]);
	if (/^-?(0|[1-9]\d*)$/.test(value)) return BigInt(value);
	return undefined;
}

/**
 * TypeBox 的 TryBigInt 规则将布尔值转为 1n 或 0n，截断数值，将 null 和 undefined
 * 转为 0n，并解析表示 bigint 的字符串。
 */
function tryBigInt(value: unknown): Converted<bigint> {
	if (typeof value === "bigint") return { value };
	if (typeof value === "boolean") return { value: value ? 1n : 0n };
	if (isFiniteNumber(value)) return { value: BigInt(Math.trunc(value)) };
	if (value === null || value === undefined) return { value: 0n };
	if (typeof value !== "string") return undefined;
	const big = bigIntOfString(value);
	if (big !== undefined) return { value: big };
	const lowercase = value.toLowerCase();
	return lowercase === "false" ? { value: 0n } : lowercase === "true" ? { value: 1n } : undefined;
}

/**
 * TypeBox 的 TryUndefined 规则将 0n、false、0、null、`"undefined"`、
 * `"null"`、`""` 和 `"0"` 转为 undefined。
 */
function tryUndefined(value: unknown): Converted<undefined> {
	if (value === undefined || value === null || value === 0n || value === false || value === 0)
		return { value: undefined };
	if (typeof value !== "string") return undefined;
	const lowercase = value.toLowerCase();
	return lowercase === "undefined" || lowercase === "null" || value === "" || value === "0"
		? { value: undefined }
		: undefined;
}

function tryBoolean(value: unknown): Converted<boolean> {
	if (typeof value === "bigint") return value === 0n ? { value: false } : value === 1n ? { value: true } : undefined;
	if (typeof value === "boolean") return { value };
	if (isFiniteNumber(value)) return value === 0 ? { value: false } : value === 1 ? { value: true } : undefined;
	if (value === null || value === undefined) return { value: false };
	if (typeof value !== "string") return undefined;
	const lowercase = value.toLowerCase();
	if (lowercase === "false" || value === "0") return { value: false };
	if (lowercase === "true" || value === "1") return { value: true };
	return undefined;
}

function tryNull(value: unknown): Converted<null> {
	if (typeof value === "bigint") return value === 0n ? { value: null } : undefined;
	if (typeof value === "boolean") return value === false ? { value: null } : undefined;
	if (isFiniteNumber(value)) return value === 0 ? { value: null } : undefined;
	if (value === null || value === undefined) return { value: null };
	if (typeof value !== "string") return undefined;
	const lowercase = value.toLowerCase();
	return lowercase === "undefined" || lowercase === "null" || value === "" || value === "0"
		? { value: null }
		: undefined;
}

function isFiniteNumber(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value);
}

// -------------------------------------------------------------------------------------------------------------------
// 按类型转换基本类型值（第三轮）
// -------------------------------------------------------------------------------------------------------------------

function typesOf(schema: SchemaObject): string[] {
	if (typeof schema.type === "string") return [schema.type];
	if (Array.isArray(schema.type)) return schema.type.filter((type): type is string => typeof type === "string");
	return [];
}

function matchesType(value: unknown, type: string): boolean {
	switch (type) {
		case "number":
			return Number.isFinite(value);
		case "integer":
			return typeof value === "number" && Number.isInteger(value);
		case "boolean":
			return typeof value === "boolean";
		case "string":
			return typeof value === "string";
		case "null":
			return value === null;
		case "bigint":
			return typeof value === "bigint";
		case "undefined":
			return value === undefined;
		case "array":
			return Array.isArray(value);
		case "object":
			return isPlainObject(value);
		default:
			return false;
	}
}

function coercePrimitive(value: unknown, type: string): unknown {
	switch (type) {
		case "number":
		case "integer": {
			if (value === null) return 0;
			if (typeof value === "string" && value.trim() !== "") {
				const parsed = Number(value);
				if (type === "number" ? Number.isFinite(parsed) : Number.isInteger(parsed)) return parsed;
			}
			if (typeof value === "boolean") return value ? 1 : 0;
			return value;
		}
		case "boolean":
			if (value === null) return false;
			if (value === "true" || value === 1) return true;
			if (value === "false" || value === 0) return false;
			return value;
		case "string":
			if (value === null) return "";
			if (typeof value === "number" || typeof value === "boolean") return String(value);
			return value;
		case "null":
			return value === "" || value === 0 || value === false ? null : value;
		default:
			return value;
	}
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
