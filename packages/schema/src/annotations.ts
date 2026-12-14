// 跟踪 unevaluatedProperties 和 unevaluatedItems 所需的注解。
// 检查时记录模式已求值的属性和数组项。只有用到这两个关键字的模式才会编译出这些闭包。

import { isObject } from "./checks.ts";
import type { Check } from "./types.ts";

/** 模式已求值的范围，包括属性名（或全部属性）、数组前缀以及匹配 `contains` 的数组项。 */
export interface Annotations {
	props: Set<string> | null;
	allProps: boolean;
	items: number;
	allItems: boolean;
	indexes: Set<number> | null;
}

/** 检查通过时，将已求值的范围记入 `a`。 */
export type AnnotatingCheck = (value: unknown, a: Annotations) => boolean;

/** 创建空注解。 */
export function newAnnotations(): Annotations {
	return { props: null, allProps: false, items: 0, allItems: false, indexes: null };
}

function merge(a: Annotations, b: Annotations): void {
	if (b.props !== null) for (const k of b.props) addProp(a, k);
	a.allProps ||= b.allProps;
	if (b.items > a.items) a.items = b.items;
	a.allItems ||= b.allItems;
	if (b.indexes !== null) for (const i of b.indexes) addIndex(a, i);
}

function addProp(a: Annotations, key: string): void {
	if (a.props === null) a.props = new Set();
	a.props.add(key);
}

function addIndex(a: Annotations, index: number): void {
	if (a.indexes === null) a.indexes = new Set();
	a.indexes.add(index);
}

export const ANNOTATING_TRUE: AnnotatingCheck = () => true;
export const ANNOTATING_FALSE: AnnotatingCheck = () => false;

/** 递归引用通过这一层间接调用实际的检查函数。 */
export function indirectAnnotating(slot: { check: AnnotatingCheck | undefined }): AnnotatingCheck {
	return (v, a) => (slot.check as AnnotatingCheck)(v, a);
}

/** 将普通检查用作带注解的检查。它不会为 unevaluated* 记录任何已求值的内容。 */
export function ignoreAnnotations(check: Check): AnnotatingCheck {
	return (v) => check(v);
}

/** 用一组新注解执行带注解的检查，仅返回检查结果。 */
export function withFreshAnnotations(check: AnnotatingCheck): Check {
	return (v) => check(v, newAnnotations());
}

/** 执行 `check` 期间，将 `uri` 压入动态作用域。 */
export function scopedAnnotating(scope: string[], uri: string, check: AnnotatingCheck): AnnotatingCheck {
	return (v, a) => {
		scope.push(uri);
		const ok = check(v, a);
		scope.pop();
		return ok;
	};
}

/** unevaluated* 只能看到当前模式的注解，不能看到父模式中其他同级子模式的注解。 */
export function isolateAnnotations(check: AnnotatingCheck): AnnotatingCheck {
	return (v, a) => {
		const b = newAnnotations();
		if (!check(v, b)) return false;
		merge(a, b);
		return true;
	};
}

/** 先检查不产生注解的关键字，再依次检查各个产生注解的部分。 */
export function annotateAll(plain: Check, parts: readonly AnnotatingCheck[]): AnnotatingCheck {
	return (v, a) => {
		if (!plain(v)) return false;
		for (let i = 0; i < parts.length; i++) if (!parts[i](v, a)) return false;
		return true;
	};
}

/**
 * 记录 `properties`、`patternProperties` 和
 * `additionalProperties` 求值过的属性。
 */
export function annotateObject(
	props: readonly (readonly [string, Check])[],
	patterns: readonly (readonly [RegExp, Check])[],
	additional: Check | undefined,
): AnnotatingCheck {
	const declared = new Set(props.map(([k]) => k));
	return (v, a) => {
		if (!isObject(v)) return true;
		const seen: string[] = [];
		for (const [k, check] of props) {
			if (!Object.hasOwn(v, k)) continue;
			if (!check(v[k])) return false;
			seen.push(k);
		}
		for (const k of Object.keys(v)) {
			let matched = declared.has(k);
			for (const [re, check] of patterns) {
				if (re.test(k)) {
					if (!check(v[k])) return false;
					matched = true;
					seen.push(k);
				}
			}
			if (!matched && additional !== undefined) {
				if (!additional(v[k])) return false;
				seen.push(k);
			}
		}
		for (const k of seen) addProp(a, k);
		return true;
	};
}

/**
 * 检查 `prefixItems`、`items`、`additionalItems` 和带数量限制的
 * `contains`，并记录求值范围。
 */
export function annotateArray(
	prefix: readonly Check[],
	rest: Check | undefined,
	contains: Check | undefined,
	minContains: number,
	maxContains: number,
): AnnotatingCheck {
	return (v, a) => {
		if (!Array.isArray(v)) return true;
		const m = Math.min(v.length, prefix.length);
		for (let i = 0; i < m; i++) if (!prefix[i](v[i])) return false;
		if (rest !== undefined) {
			for (let i = prefix.length; i < v.length; i++) if (!rest(v[i])) return false;
			a.allItems = true;
		}
		if (m > a.items) a.items = m;
		if (contains !== undefined) {
			let n = 0;
			for (let i = 0; i < v.length; i++) {
				if (contains(v[i])) {
					n++;
					addIndex(a, i);
				}
			}
			if (n < minContains || n > maxContains) return false;
		}
		return true;
	};
}

/** 合并 `anyOf` 每个通过分支的注解。设置 `exactlyOne` 后按 `oneOf` 处理。 */
export function annotateAny(branches: readonly AnnotatingCheck[], exactlyOne: boolean): AnnotatingCheck {
	return (v, a) => {
		let n = 0;
		for (const branch of branches) {
			const b = newAnnotations();
			if (branch(v, b)) {
				n++;
				merge(a, b);
			}
		}
		return exactlyOne ? n === 1 : n > 0;
	};
}

/** 处理 `if`、`then` 和 `else`。即使没有 `then`，通过的 `if` 也会贡献注解。 */
export function annotateIf(
	cond: AnnotatingCheck,
	then: AnnotatingCheck | undefined,
	otherwise: AnnotatingCheck | undefined,
): AnnotatingCheck {
	return (v, a) => {
		const b = newAnnotations();
		if (cond(v, b)) {
			merge(a, b);
			return then === undefined || then(v, a);
		}
		return otherwise === undefined || otherwise(v, a);
	};
}

/** 处理一条 `dependentSchemas` 依赖。 */
export function annotateDependent(key: string, check: AnnotatingCheck): AnnotatingCheck {
	return (v, a) => !isObject(v) || !Object.hasOwn(v, key) || check(v, a);
}

/** 对 `unevaluatedProperties`，其他关键字尚未求值的每个属性都要通过 `check`。 */
export function unevaluatedProperties(check: Check): AnnotatingCheck {
	return (v, a) => {
		if (!isObject(v) || a.allProps) return true;
		for (const k of Object.keys(v)) if (!(a.props?.has(k) ?? false) && !check(v[k])) return false;
		a.allProps = true;
		return true;
	};
}

/** 对 `unevaluatedItems`，其他关键字尚未求值的每个数组项都要通过 `check`。 */
export function unevaluatedItems(check: Check): AnnotatingCheck {
	return (v, a) => {
		if (!Array.isArray(v) || a.allItems) return true;
		for (let i = a.items; i < v.length; i++) if (!(a.indexes?.has(i) ?? false) && !check(v[i])) return false;
		a.allItems = true;
		return true;
	};
}
