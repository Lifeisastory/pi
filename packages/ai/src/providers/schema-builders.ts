// 构建 pi-ai 自身的配置模式（模型元数据、兼容设置等）。
// 使用 pi-schema 构建器复现原 TypeBox 模式结构，使 models.json 和模型目录的校验行为保持一致。

import {
	type Annotations,
	obj,
	type Properties,
	type Schema,
	type Static,
	type StaticObject,
} from "@earendil-works/pi-schema";

/** 通过 `additionalProperties: true` 明确允许额外属性的对象。 */
export function openObject<const P extends Properties>(
	properties: P,
	options: Annotations<StaticObject<P>> & { readonly additionalProperties?: true } = {},
): Schema<StaticObject<P>> {
	const { additionalProperties, ...annotations } = options;
	const schema = obj(properties, { ...annotations, open: true });
	return additionalProperties ? { ...schema, additionalProperties } : schema;
}

/** 限定为单个字符串的模式 `{ type: "string", const: value }`。 */
export function stringLiteral<const V extends string>(value: V, options: Annotations<V> = {}): Schema<V> {
	return { type: "string", const: value, ...options };
}

/**
 * 键为任意字符串、值符合 `value` 模式的对象，即 `{ type: "object", patternProperties: { "^.*$": value } }`。
 */
export function stringRecord<S extends Schema>(
	value: S,
	options: Annotations<Record<string, Static<S>>> = {},
): Schema<Record<string, Static<S>>> {
	return { type: "object", patternProperties: { "^.*$": value }, ...options };
}
