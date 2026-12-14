// Zod 使用自己的模式体系。速度测试直接编写原生 Zod 模式，封闭对象使用 z.strictObject，
// 带标签的联合类型使用 z.discriminatedUnion，递归使用 z.lazy。样本集通过 `nativeZod`
// 构造相同形式的原生调用。仅在一致性测试中使用仍带有实验性质的 JSON Schema 导入接口 z.fromJSONSchema。

import * as z from "zod";
import type { JsonSchema } from "../../src/index.ts";
import { cases } from "./cases.ts";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const block = z.discriminatedUnion("kind", [
	z.strictObject({ kind: z.literal("text"), text: z.string() }),
	z.strictObject({
		kind: z.literal("image"),
		src: z.string(),
		width: z.number().int().min(0),
		height: z.number().int().min(0),
		alt: z.string().optional(),
	}),
	z.strictObject({ kind: z.literal("code"), lang: z.enum(["ts", "js", "py"]), source: z.string() }),
]);

const id = z.number().int().min(0);

const range = z.strictObject({ start: z.number().int().min(1), end: z.number().int().min(1) });
const replace = z.strictObject({ oldText: z.string(), newText: z.string() });
const lineEdit = z.strictObject({ range, text: z.string() });

const richText = z.strictObject({
	type: z.enum(["text", "mention"]),
	content: z.string().max(2000),
	annotations: z.strictObject({ bold: z.boolean(), italic: z.boolean(), color: z.string() }).optional(),
});

type PageBlock = {
	type: "paragraph" | "heading_1" | "heading_2" | "bulleted_list_item" | "to_do";
	rich_text: z.infer<typeof richText>[];
	checked?: boolean;
	children?: PageBlock[];
};

const pageBlock: z.ZodType<PageBlock> = z.lazy(() =>
	z.strictObject({
		type: z.enum(["paragraph", "heading_1", "heading_2", "bulleted_list_item", "to_do"]),
		rich_text: z.array(richText),
		checked: z.boolean().optional(),
		children: z.array(pageBlock).optional(),
	}),
);

/** 按用例名称组织的原生 Zod 速度测试模式，与 cases.ts 中的 JSON Schema 一一对应。 */
const native: Record<string, z.ZodType> = {
	"small closed object": z.strictObject({ text: z.string() }),
	"nested object with tagged unions": z.strictObject({
		id: z.string().regex(uuid),
		title: z.string().min(1).max(200),
		tags: z.array(z.string()).max(16),
		author: z.strictObject({ name: z.string(), email: z.string().optional() }),
		blocks: z.array(block),
		score: z.number().min(0).max(1).optional(),
		draft: z.boolean().optional(),
	}),
	"message union of 5": z.discriminatedUnion("kind", [
		z.strictObject({
			kind: z.literal("hello"),
			protocol: z.number().int().min(0),
			incarnation: z.string().regex(uuid),
			calls: z.number().int().min(1),
		}),
		z.strictObject({
			kind: z.literal("hold"),
			hold: id,
			type: z.string(),
			version: z.number().int().min(1),
			fingerprint: z.string().regex(/^[0-9a-f]{16}$/),
			params: z.unknown(),
			address: z.strictObject({ kind: z.string(), params: z.unknown() }),
			chain: z.array(z.string().regex(uuid)).max(64).optional(),
		}),
		z.strictObject({ kind: z.literal("release"), hold: id }),
		z.strictObject({ kind: z.literal("call"), call: id, hold: id, method: id, args: z.unknown().optional() }),
		z.strictObject({ kind: z.literal("abort"), call: id }),
	]),
	"tool: read": z.object({ path: z.string(), offset: z.number().optional(), limit: z.number().optional() }),
	"tool: edit": z.object({ path: z.string(), edits: z.array(z.object({ oldText: z.string(), newText: z.string() })) }),
	"tool: bash": z.object({ command: z.string(), timeout: z.number().optional() }),
	"MCP create_issue (pattern, anyOf, enum)": z.strictObject({
		owner: z
			.string()
			.min(1)
			.regex(/^[A-Za-z0-9-]+$/),
		repo: z
			.string()
			.min(1)
			.regex(/^[A-Za-z0-9._-]+$/),
		title: z.string().min(1),
		body: z.string().optional(),
		labels: z.array(z.string()).optional(),
		assignees: z.array(z.string()).optional(),
		milestone: z.number().nullable().optional(),
		state: z.enum(["open", "closed"]).optional(),
	}),
	"MCP edit_file ($ref, anyOf)": z.strictObject({
		path: z.string().regex(/^(\/|\.\/|[A-Za-z]:\\)?[^\u0000]+$/),
		edits: z.array(z.union([replace, lineEdit])).min(1),
		dryRun: z.boolean().optional(),
	}),
	"MCP create_page (recursive $ref, oneOf)": z.strictObject({
		parent: z.union([
			z.strictObject({ page_id: z.string().regex(uuid) }),
			z.strictObject({ database_id: z.string().regex(uuid) }),
		]),
		title: z.string().min(1),
		due: z
			.string()
			.regex(/^\d{4}-\d{2}-\d{2}$/)
			.optional(),
		children: z.array(pageBlock).max(100).optional(),
	}),
};

/** 为各速度测试用例的 JSON Schema 提供对应的原生 Zod 模式。 */
export const nativeCases: ReadonlyMap<JsonSchema, z.ZodType> = new Map(
	cases.map((c) => {
		const schema = native[c.name];
		if (schema === undefined) throw new Error(`No native Zod schema for the case ${c.name}`);
		return [c.schema, schema];
	}),
);

type Json = Record<string, unknown>;

/**
 * 将 corpus.ts 中的样本模式转换为开发者通常编写的原生 Zod 模式。支持对象（封闭对象启用严格模式）、带长度限制、
 * 正则表达式或枚举的字符串、有界整数、数值、布尔值、字符串数组和描述。通过常量复用 $defs。遇到其他结构会抛错。
 */
export function nativeZod(schema: Json, root: Json = schema): z.ZodType {
	if (typeof schema.$ref === "string") {
		const name = schema.$ref.replace("#/$defs/", "");
		return nativeZod((root.$defs as Record<string, Json>)[name], root);
	}
	const built = nativeType(schema, root);
	return typeof schema.description === "string" ? built.describe(schema.description) : built;
}

function nativeType(schema: Json, root: Json): z.ZodType {
	switch (schema.type) {
		case "object": {
			const required = new Set(schema.required as string[]);
			const shape: Record<string, z.ZodType> = {};
			for (const [key, value] of Object.entries(schema.properties as Record<string, Json>)) {
				const property = nativeZod(value, root);
				shape[key] = required.has(key) ? property : property.optional();
			}
			return schema.additionalProperties === false ? z.strictObject(shape) : z.object(shape);
		}
		case "string": {
			if (Array.isArray(schema.enum)) return z.enum(schema.enum as [string, ...string[]]);
			let string = z.string();
			if (typeof schema.minLength === "number") string = string.min(schema.minLength);
			if (typeof schema.maxLength === "number") string = string.max(schema.maxLength);
			if (typeof schema.pattern === "string") string = string.regex(new RegExp(schema.pattern));
			return string;
		}
		case "integer":
			return z
				.number()
				.int()
				.min(schema.minimum as number)
				.max(schema.maximum as number);
		case "number":
			return z.number();
		case "boolean":
			return z.boolean();
		case "array":
			return z.array(z.string()).max(schema.maxItems as number);
		default:
			throw new Error(`No native Zod builder for ${JSON.stringify(schema).slice(0, 80)}`);
	}
}

/** 将指定的草案版本传给 z.fromJSONSchema。该接口仅接受本地 $ref，因此不传入远程文档。 */
export function zodFromJsonSchema(schema: JsonSchema, draft: "2020-12" | "7"): z.ZodType {
	return z.fromJSONSchema(schema as never, { defaultTarget: draft === "7" ? "draft-7" : "draft-2020-12" });
}
