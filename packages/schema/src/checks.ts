// 检查函数工厂返回的闭包只捕获参数，不捕获编译器，因而编译完成后可以释放编译期间的状态。类型、常量、
// 枚举和边界等叶节点检查用操作码和参数登记，便于在对象和数组的遍历中内联执行。

import type { Check } from "./types.ts";

export const ALWAYS: Check = () => true;
export const NEVER: Check = () => false;
const IS_STRING: Check = (v) => typeof v === "string";
const IS_NUMBER: Check = (v) => Number.isFinite(v);
const IS_INTEGER: Check = (v) => Number.isInteger(v);
const IS_BOOLEAN: Check = (v) => typeof v === "boolean";
const IS_NULL: Check = (v) => v === null;
export const IS_ARRAY: Check = (v) => Array.isArray(v);
const IS_BYTES: Check = (v) => v instanceof Uint8Array;
const IS_BIGINT: Check = (v) => typeof v === "bigint";
const IS_UNDEFINED: Check = (v) => v === undefined;
export const IS_OBJECT: Check = (v) => isObject(v);

/** 判断 `v` 是否为 JSON 对象，排除 null、数组和字节序列。 */
export function isObject(v: unknown): v is Record<string, unknown> {
	return typeof v === "object" && v !== null && !Array.isArray(v) && !(v instanceof Uint8Array);
}

/**
 * 按 `type` 名称选择检查函数。`bytes`（Uint8Array）、`bigint`（TypeBox 的
 * `Type.BigInt`）和 `undefined`（`Type.Undefined`）扩展了 JSON Schema，
 * 以支持不经过 JSON 的值。与 TypeBox 一样，`number` 只接受有限数。NaN 和 Infinity
 * 只能由代码生成，JSON 无法表示。
 */
export const TYPE_CHECKS: ReadonlyMap<string, Check> = new Map([
	["string", IS_STRING],
	["number", IS_NUMBER],
	["integer", IS_INTEGER],
	["boolean", IS_BOOLEAN],
	["null", IS_NULL],
	["array", IS_ARRAY],
	["object", IS_OBJECT],
	["bytes", IS_BYTES],
	["bigint", IS_BIGINT],
	["undefined", IS_UNDEFINED],
]);

/**
 * 用操作码和参数表示叶节点检查。遍历对象和数组时通过 `leafOk` 执行，便于内联 switch 分支。
 * 通过函数列表间接调用时无法内联。
 */
export type Leaf = readonly [code: number, arg: unknown];

const leaves = new WeakMap<Check, Leaf>([
	[IS_STRING, [1, undefined]],
	[IS_NUMBER, [2, undefined]],
	[IS_INTEGER, [3, undefined]],
	[IS_BOOLEAN, [4, undefined]],
	[IS_NULL, [5, undefined]],
	[ALWAYS, [6, undefined]],
]);

/** 返回 `check` 对应的叶节点表示，非叶节点返回 undefined。 */
export function leafOf(check: Check): Leaf | undefined {
	return leaves.get(check);
}

function leaf(code: number, arg: unknown, check: Check): Check {
	leaves.set(check, [code, arg]);
	return check;
}

/** 数值或字符串长度叶节点的边界。 */
class Bounds {
	readonly min: number;
	readonly max: number;
	readonly xmin: number;
	readonly xmax: number;

	constructor(min: number, max: number, xmin: number, xmax: number) {
		this.min = min;
		this.max = max;
		this.xmin = xmin;
		this.xmax = xmax;
	}
}

// 操作码 1 到 6 表示基本类型和 `true`，其他操作码会读取参数。
function leafOk(code: number, x: unknown, arg: unknown): boolean {
	switch (code) {
		case 1:
			return typeof x === "string";
		case 2:
			return Number.isFinite(x);
		case 3:
			return Number.isInteger(x);
		case 4:
			return typeof x === "boolean";
		case 5:
			return x === null;
		case 7:
			return x === arg;
		case 8: {
			const list = arg as readonly unknown[];
			for (let i = 0; i < list.length; i++) if (list[i] === x) return true;
			return false;
		}
		case 9:
			return (typeBits(x) & (arg as number)) !== 0;
		case 10:
			return Number.isInteger(x) && inBounds(x as number, arg as Bounds);
		case 11:
			return Number.isFinite(x) && inBounds(x as number, arg as Bounds);
		case 12:
			return typeof x === "string" && lengthOk(x, (arg as Bounds).min, (arg as Bounds).max);
		case 13:
			return typeof x === "string" && (arg as RegExp).test(x);
		default:
			return true;
	}
}

function inBounds(x: number, b: Bounds): boolean {
	return x >= b.min && x <= b.max && x > b.xmin && x < b.xmax;
}

/** 对象或数组的组合检查如何判断类型，可跳过类型检查、严格限定类型或放行其他类型。 */
export const GUARD_NONE = 0;
export const GUARD_STRICT = 1;
export const GUARD_LOOSE = 2;
export type Guard = typeof GUARD_NONE | typeof GUARD_STRICT | typeof GUARD_LOOSE;

/** 对象检查中已声明属性的标志，由叶节点操作码和两个标志位组成。 */
export const CODE = 15;
export const REQUIRED = 16;
export const INHERITED = 32;

/** 要求 `parts` 全部通过。只有两项或三项时使用无循环的专用闭包。 */
export function and(parts: readonly Check[]): Check {
	switch (parts.length) {
		case 0:
			return ALWAYS;
		case 1:
			return parts[0];
		case 2: {
			const [a, b] = parts;
			return (v) => a(v) && b(v);
		}
		case 3: {
			const [a, b, c] = parts;
			return (v) => a(v) && b(v) && c(v);
		}
		default:
			return (v) => {
				for (let i = 0; i < parts.length; i++) if (!parts[i](v)) return false;
				return true;
			};
	}
}

/** 供递归引用间接调用的检查函数，实际实现稍后填入。 */
export function indirect(slot: { check: Check | undefined }): Check {
	return (v) => (slot.check as Check)(v);
}

/** 执行 `check` 时将 `uri` 压入动态作用域，仅用于含 `$dynamicRef` 的模式。 */
export function scopedCheck(scope: string[], uri: string, check: Check): Check {
	return (v) => {
		scope.push(uri);
		const ok = check(v);
		scope.pop();
		return ok;
	};
}

/** 接受任一指定类型。 */
export function typeCheck(types: readonly unknown[]): Check {
	if (types.length === 1) return (typeof types[0] === "string" ? TYPE_CHECKS.get(types[0]) : undefined) ?? NEVER;
	return maskCheck(typeMask(types));
}

const TYPE_BITS: ReadonlyMap<string, number> = new Map([
	["string", 1],
	["number", 2],
	["integer", 4],
	["boolean", 8],
	["null", 16],
	["array", 32],
	["object", 64],
	["bytes", 128],
	["bigint", 256],
	["undefined", 512],
]);

/** 将指定类型编码为位掩码，忽略未知的类型名。 */
export function typeMask(types: readonly unknown[]): number {
	let mask = 0;
	for (const t of types) if (typeof t === "string") mask |= TYPE_BITS.get(t) ?? 0;
	return mask;
}

/** `v` 对应的类型位。整数同时具有 `number` 和 `integer` 位，NaN 和 Infinity 两者都不具备。 */
function typeBits(v: unknown): number {
	switch (typeof v) {
		case "string":
			return 1;
		case "number":
			return Number.isInteger(v) ? 6 : Number.isFinite(v) ? 2 : 0;
		case "boolean":
			return 8;
		case "object":
			return v === null ? 16 : Array.isArray(v) ? 32 : v instanceof Uint8Array ? 128 : 64;
		case "bigint":
			return 256;
		case "undefined":
			return 512;
		default:
			return 0;
	}
}

function maskCheck(mask: number): Check {
	return leaf(9, mask, (v) => (typeBits(v) & mask) !== 0);
}

/** 对 `anyOf` 中只指定类型的分支，用 `mask` 合并为一次类型检查。其余分支各自检查。 */
export function maskedAnyCheck(mask: number, checks: readonly Check[]): Check {
	if (checks.length === 0) return maskCheck(mask);
	const rest = checks.length === 1 ? checks[0] : anyCheck(checks);
	return (v) => (typeBits(v) & mask) !== 0 || rest(v);
}

/** 长度在指定范围内的 Uint8Array。 */
export function bytesCheck(min: number, max: number): Check {
	return (v) => v instanceof Uint8Array && v.length >= min && v.length <= max;
}

/** 计算 `s` 的 Unicode 码点数。JSON Schema 按码点计算字符串长度，不能直接使用 UTF-16 码元数。 */
export function codePoints(s: string): number {
	let n = 0;
	for (let i = 0; i < s.length; i++, n++) {
		const c = s.charCodeAt(i);
		// 高代理码元后紧接低代理码元才构成一对。未配对的代理码元单独算一个码点。
		if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
			const next = s.charCodeAt(i + 1);
			if (next >= 0xdc00 && next <= 0xdfff) i++;
		}
	}
	return n;
}

// 码点数介于 UTF-16 码元数的一半和全部之间，多数字符串可直接据此判定长度是否合规。
function lengthOk(s: string, min: number, max: number): boolean {
	const units = s.length;
	if (units < min) return false;
	if (units < 2 * min && codePoints(s) < min) return false;
	return units <= max || codePoints(s) <= max;
}

/** 检查字符串长度、正则表达式和格式。 */
export function stringCheck(
	strict: boolean,
	min: number,
	max: number,
	re: RegExp | undefined,
	format: ((value: string) => boolean) | undefined,
): Check {
	if (re !== undefined && min === 0 && max === Number.POSITIVE_INFINITY && format === undefined) {
		return strict
			? leaf(13, re, (v) => typeof v === "string" && re.test(v))
			: (v) => typeof v !== "string" || re.test(v);
	}
	if (re === undefined && format === undefined) {
		return strict
			? leaf(12, new Bounds(min, max, 0, 0), (v) => typeof v === "string" && lengthOk(v, min, max))
			: (v) => typeof v !== "string" || lengthOk(v, min, max);
	}
	return (v) => {
		if (typeof v !== "string") return !strict;
		return lengthOk(v, min, max) && (re === undefined || re.test(v)) && (format === undefined || format(v));
	};
}

/** 数值边界可以是 number 或 bigint。TypeBox 的 `Type.BigInt` 使用 bigint 表示边界。 */
export type Bound = number | bigint;

/**
 * 按 TypeBox 规则检查 number 和 bigint。两类边界均可与两类值比较。`mode` 为 0
 * 时放行其他类型，为 1、2、3 时分别要求 number、整数、bigint。
 */
export function numberCheck(
	mode: 0 | 1 | 2 | 3,
	min: Bound,
	max: Bound,
	xmin: Bound,
	xmax: Bound,
	multipleOf: Bound | undefined,
): Check {
	const check: Check = (v) => {
		if (typeof v !== "number" && typeof v !== "bigint") return mode === 0;
		if (mode === 3 ? typeof v !== "bigint" : mode !== 0 && !Number.isFinite(v)) return false;
		if (mode === 2 && !Number.isInteger(v)) return false;
		return v >= min && v <= max && v > xmin && v < xmax && (multipleOf === undefined || isMultiple(v, multipleOf));
	};
	const plain =
		typeof min === "number" && typeof max === "number" && typeof xmin === "number" && typeof xmax === "number";
	if (mode === 0 || mode === 3 || multipleOf !== undefined || !plain) return check;
	return leaf(mode === 2 ? 10 : 11, new Bounds(min, max, xmin, xmax), check);
}

/**
 * 精确判断 `v` 是否为 `d` 的整数倍。浮点运算中 0.0075 / 0.0001 会得到
 * 74.99999999999999。任一参数为 bigint 时使用精确整数运算，bigint
 * 与零或非整数的倍数检查返回 false。
 *
 * TypeBox 会在这些情况下抛错（如 `BigInt(0.5)` 或除以零）。这里要求对任何值都返回检查结果，
 * 实际模式通常也不会为 bigint 指定小数或零作为 `multipleOf`。
 */
export function isMultiple(v: Bound, d: Bound): boolean {
	if (typeof v === "bigint" || typeof d === "bigint") {
		if ((typeof v === "number" && !Number.isInteger(v)) || (typeof d === "number" && !Number.isInteger(d)))
			return false;
		const divisor = BigInt(d);
		return divisor !== 0n && BigInt(v) % divisor === 0n;
	}
	const q = v / d;
	if (Number.isInteger(q)) return true;
	if (!Number.isFinite(q)) return v % d === 0;
	const [vc, ve] = decimal(v);
	const [dc, de] = decimal(d);
	return ve >= de ? (vc * 10n ** BigInt(ve - de)) % dc === 0n : vc % (dc * 10n ** BigInt(de - ve)) === 0n;
}

function decimal(x: number): [bigint, number] {
	const [mantissa, exponent = "0"] = Math.abs(x).toString().split("e");
	const point = mantissa.indexOf(".");
	const fraction = point < 0 ? 0 : mantissa.length - point - 1;
	return [BigInt(mantissa.replace(".", "")), Number(exponent) - fraction];
}

/** 用 `inner` 检查对象，除非启用 `strict`，否则放行其他值。 */
export function guardObject(inner: Check, strict: boolean): Check {
	return strict ? (v) => isObject(v) && inner(v) : (v) => !isObject(v) || inner(v);
}

/** 用 `inner` 检查数组，除非启用 `strict`，否则放行其他值。 */
export function guardArray(inner: Check, strict: boolean): Check {
	return strict ? (v) => Array.isArray(v) && inner(v) : (v) => !Array.isArray(v) || inner(v);
}

/**
 * 检查已声明属性的对象，`entries` 为每个属性存储 `[key, check, flags]`。通过
 * for...in 遍历对象自身的键并在声明中查找，启用 `closed` 时拒绝其他键。这样 V8 可以从枚举缓存读取
 * `o[k]`，避免按名称列表逐个取值。值为 `undefined` 的可选属性视为缺失。
 */
export function declaredObject(
	entries: readonly unknown[],
	requiredCount: number,
	closed: boolean,
	guard: Guard,
): Check {
	const n = entries.length;
	return (v) => {
		if (guard !== GUARD_NONE && !isObject(v)) return guard === GUARD_LOOSE;
		// 类型已由上方的检查保证。使用 GUARD_NONE 时由调用方保证。
		const o = v as Record<string, unknown>;
		let required = 0;
		let next = 0;
		for (const k in o) {
			// 键通常按声明顺序出现，先尝试上次匹配项的下一项，再进行搜索。
			let i = next;
			if (entries[i] !== k) {
				i = 0;
				while (i < n && entries[i] !== k) i += 3;
				if (i === n) {
					if (closed) return false;
					continue;
				}
			}
			next = i + 3;
			const x = o[k];
			const f = entries[i + 2] as number;
			// 值为 undefined 的可选属性视为缺失。必填属性则视为存在，由模式决定是否接受 undefined（如
			// TypeBox 的 Type.Undefined、Unknown 和 Any）。
			if (x === undefined && !(f & REQUIRED)) continue;
			const c = f & CODE;
			if (c !== 0 ? !leafOk(c, x, entries[i + 1]) : !(entries[i + 1] as Check)(x)) return false;
			if (f & REQUIRED) required++;
		}
		return required === requiredCount;
	};
}

/** 检查对象的已声明属性、未声明但必填的键、匹配正则表达式的属性和额外属性。 */
export function openObject(
	entries: readonly unknown[],
	keys: readonly string[],
	extraRequired: readonly string[],
	patterns: readonly (readonly [RegExp, Check])[],
	additional: Check | undefined,
	guard: Guard,
): Check {
	const known = patterns.length > 0 || additional !== undefined ? new Set(keys) : undefined;
	return (v) => {
		if (guard !== GUARD_NONE && !isObject(v)) return guard === GUARD_LOOSE;
		const o = v as Record<string, unknown>;
		for (let i = 0; i < entries.length; i += 3) {
			const k = entries[i] as string;
			const x = o[k];
			const f = entries[i + 2] as number;
			// 属性缺失，或可选属性值为 undefined（也视为缺失），见 declaredObject。
			if ((x === undefined && !(f & REQUIRED && Object.hasOwn(o, k))) || (f & INHERITED && !Object.hasOwn(o, k))) {
				if (f & REQUIRED) return false;
				continue;
			}
			const c = f & CODE;
			if (c !== 0 ? !leafOk(c, x, entries[i + 1]) : !(entries[i + 1] as Check)(x)) return false;
		}
		for (let i = 0; i < extraRequired.length; i++) if (!Object.hasOwn(o, extraRequired[i])) return false;
		if (known === undefined) return true;
		for (const k of Object.keys(o)) {
			let matched = known.has(k);
			for (let i = 0; i < patterns.length; i++) {
				if (patterns[i][0].test(k)) {
					matched = true;
					if (!patterns[i][1](o[k])) return false;
				}
			}
			if (!matched && additional !== undefined && !additional(o[k])) return false;
		}
		return true;
	};
}

/** 检查 `v` 的所有属性名是否均通过 `check`，已知 `v` 为对象。 */
export function propertyNamesCheck(check: Check): Check {
	return (v) => {
		for (const k in v as object) if (!check(k)) return false;
		return true;
	};
}

/** 检查对象 `v` 的 `minProperties` 和 `maxProperties`。 */
export function propertyCountCheck(min: number, max: number): Check {
	return (v) => {
		let n = 0;
		for (const _ in v as object) n++;
		return n >= min && n <= max;
	};
}

/** 检查对象 `v` 的 `dependentRequired`。 */
export function dependentRequiredCheck(entries: readonly (readonly [string, readonly string[]])[]): Check {
	return (v) => {
		const o = v as object;
		for (const [k, list] of entries)
			if (Object.hasOwn(o, k)) for (const r of list) if (!Object.hasOwn(o, r)) return false;
		return true;
	};
}

/** 检查对象 `v` 的 `dependentSchemas`。 */
export function dependentSchemasCheck(entries: readonly (readonly [string, Check])[]): Check {
	return (v) => {
		for (const [k, check] of entries) if (Object.hasOwn(v as object, k) && !check(v)) return false;
		return true;
	};
}

const NO_LEAF: Leaf = [0, undefined];

/** 常见数组只需一个闭包即可检查类型、长度、前缀元素及其后的各项。 */
export function listCheck(
	guard: Guard,
	min: number,
	max: number,
	prefix: readonly Check[],
	rest: Check | undefined,
): Check {
	const n = prefix.length;
	const [code, arg] = (rest === undefined ? undefined : leafOf(rest)) ?? NO_LEAF;
	return (v) => {
		if (!Array.isArray(v)) return guard === GUARD_LOOSE;
		const length = v.length;
		if (length < min || length > max) return false;
		const m = length < n ? length : n;
		for (let i = 0; i < m; i++) if (!prefix[i](v[i])) return false;
		if (rest === undefined) return true;
		if (code !== 0) {
			for (let i = n; i < length; i++) if (!leafOk(code, v[i], arg)) return false;
			return true;
		}
		for (let i = n; i < length; i++) if (!rest(v[i])) return false;
		return true;
	};
}

/** 检查数组 `v` 的前缀元素及其后的各项。 */
export function itemsCheck(prefix: readonly Check[], rest: Check | undefined): Check {
	return listCheck(GUARD_NONE, 0, Number.POSITIVE_INFINITY, prefix, rest);
}

/** 检查数组 `v` 的 `minItems` 和 `maxItems`。 */
export function lengthCheck(min: number, max: number): Check {
	return (v) => (v as unknown[]).length >= min && (v as unknown[]).length <= max;
}

/** 检查数组 `v` 的 `contains` 及匹配数量范围。 */
export function containsCheck(check: Check, min: number, max: number): Check {
	return (v) => {
		const list = v as unknown[];
		let n = 0;
		for (let i = 0; i < list.length; i++) if (check(list[i]) && ++n > max) return false;
		return n >= min;
	};
}

/** 检查数组 `v` 是否满足 `uniqueItems`。 */
export function uniqueCheck(v: unknown): boolean {
	const list = v as unknown[];
	for (let i = 1; i < list.length; i++) for (let j = 0; j < i; j++) if (deepEqual(list[i], list[j])) return false;
	return true;
}

/** 检查 `enum` 时，基本类型值不超过 8 个就顺序查找，更多时用 Set，对象和数组按深度相等判断。 */
export function enumCheck(values: readonly unknown[]): Check {
	const primitives = values.filter((x) => typeof x !== "object" || x === null);
	if (primitives.length === values.length && primitives.length <= 8) {
		return leaf(8, primitives, (v) => {
			for (let i = 0; i < primitives.length; i++) if (primitives[i] === v) return true;
			return false;
		});
	}
	const set = new Set(primitives);
	const objects = values.filter((x) => typeof x === "object" && x !== null);
	return (v) => set.has(v) || (typeof v === "object" && objects.some((o) => deepEqual(v, o)));
}

/** 检查是否等于 `const` 指定的值。 */
export function constCheck(value: unknown): Check {
	if (typeof value !== "object" || value === null) return leaf(7, value, (v) => v === value);
	return (v) => deepEqual(v, value);
}

/** 检查是否至少满足 `anyOf` 中的一个分支。 */
export function anyCheck(checks: readonly Check[]): Check {
	return (v) => {
		for (let i = 0; i < checks.length; i++) if (checks[i](v)) return true;
		return false;
	};
}

/** 检查是否恰好满足 `oneOf` 中的一个分支。 */
export function oneCheck(checks: readonly Check[]): Check {
	return (v) => {
		let n = 0;
		for (let i = 0; i < checks.length; i++) if (checks[i](v) && ++n > 1) return false;
		return n === 1;
	};
}

/** 对 `not` 中子模式的检查结果取反。 */
export function notCheck(check: Check): Check {
	return (v) => !check(v);
}

/** 按 `if` 的结果选择执行 `then` 或 `else`。 */
export function ifCheck(cond: Check, then: Check, otherwise: Check): Check {
	return (v) => (cond(v) ? then(v) : otherwise(v));
}

/** 以 `key` 的常量值为标签的对象联合类型。标签选出唯一可能匹配的分支。 */
export function taggedCheck(key: string, tags: readonly unknown[], checks: readonly Check[]): Check {
	return (v) => {
		if (!isObject(v)) return false;
		const tag = v[key];
		for (let i = 0; i < tags.length; i++) if (tags[i] === tag) return checks[i](v);
		return false;
	};
}

/**
 * 按 `const`、`enum` 和 `uniqueItems` 的规则判断 JSON 值是否相等。基本类型值必须相同，
 * 数组各项按顺序相等，对象的键集合相同且对应值相等，键的顺序不限。
 */
export function deepEqual(a: unknown, b: unknown): boolean {
	if (a === b) return true;
	if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
	const array = Array.isArray(a);
	if (array !== Array.isArray(b)) return false;
	if (array) {
		const x = a as unknown[];
		const y = b as unknown[];
		if (x.length !== y.length) return false;
		for (let i = 0; i < x.length; i++) if (!deepEqual(x[i], y[i])) return false;
		return true;
	}
	const x = a as Record<string, unknown>;
	const y = b as Record<string, unknown>;
	const keys = Object.keys(x);
	if (keys.length !== Object.keys(y).length) return false;
	for (const k of keys) if (!Object.hasOwn(y, k) || !deepEqual(x[k], y[k])) return false;
	return true;
}
