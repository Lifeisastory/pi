// 在一次编译期间解析根模式和已注册文档中的模式资源、锚点和 JSON 指针。Resolver 只在编译模式或解释错误时使用。

import type { CompileOptions, JsonSchema, SchemaObject } from "./types.ts";

/** 模式及其解析引用时所用的基准 URI。 */
export interface Resolved {
	readonly node: unknown;
	readonly base: string;
}

/** 未声明 `$id` 的根模式使用此基准 URI 解析相对引用。 */
export const DEFAULT_BASE = "https://json-schema.invalid/root.json";

/**
 * 解析根模式和已注册文档中的引用。首次遇到引用或 `$id` 才建立索引。两者均不存在时无需遍历模式查找标识符。
 */
export class Resolver {
	readonly draft: "2020-12" | "7";
	/** 开始遍历根模式时使用的基准 URI。遍历器通过 `baseFor` 应用根模式自己的 `$id`。 */
	readonly rootBase = DEFAULT_BASE;
	/** 从模式对象映射到建立索引时使用的基准 URI。 */
	readonly baseOf = new Map<object, string>();
	/** 从各 `$dynamicAnchor` 的 URI（含 `#name` 片段）映射到对应模式。 */
	readonly dynamicAnchors = new Map<string, SchemaObject>();
	private readonly root: JsonSchema;
	private readonly options: CompileOptions;
	private readonly registry = new Map<string, JsonSchema>();
	private readonly rejectUnresolved: boolean;
	/** 启用 `unresolvedRefs: "reject"` 后，记录未找到目标而解析为 `false` 的引用。 */
	private readonly unresolved = new Set<string>();
	private readonly resources = new Map<string, unknown>();
	private readonly anchors = new Map<string, SchemaObject>();
	private indexed = false;

	constructor(root: JsonSchema, options: CompileOptions) {
		this.draft = options.draft === "7" ? "7" : "2020-12";
		this.root = root;
		this.options = options;
		this.rejectUnresolved = options.unresolvedRefs === "reject";
	}

	/**
	 * 计算父级基准为 `base` 的 `node` 的基准 URI。除非草案 7 使 `$id` 失效，否则节点的 `$id`
	 * 会改变基准。已有索引时直接查表，已解析的引用目标自带基准。
	 */
	baseFor(node: SchemaObject, base: string): string {
		let indexed = this.baseOf.get(node);
		if (indexed !== undefined) return indexed;
		const id = node.$id;
		if (typeof id !== "string") return base;
		// 应用 `$id` 前先建立索引，避免调用方的 `base` 已包含它时重复应用。
		if (!this.indexed) {
			this.ensureIndexed();
			indexed = this.baseOf.get(node);
			if (indexed !== undefined) return indexed;
		}
		if (this.draft === "7" && (typeof node.$ref === "string" || id.startsWith("#"))) return base;
		return documentOf(resolveUri(id, base));
	}

	/** 为根模式和已注册文档的 URI 建立一次索引。 */
	ensureIndexed(): void {
		if (this.indexed) return;
		this.indexed = true;
		for (const [uri, schema] of Object.entries(this.options.schemas ?? {})) {
			this.registry.set(documentOf(resolveUri(uri, DEFAULT_BASE)), schema);
		}
		this.resources.set(DEFAULT_BASE, this.root);
		this.index(this.root, DEFAULT_BASE);
	}

	/**
	 * 返回引用指向的模式及编译该模式时的基准 URI。引用无目标时默认抛错，若指定
	 * `unresolvedRefs: "reject"` 则解析为拒绝所有值的模式 `false`。
	 */
	resolve(ref: string, base: string): Resolved {
		this.ensureIndexed();
		if (!this.rejectUnresolved) return this.find(ref, base);
		try {
			return this.find(ref, base);
		} catch {
			this.unresolved.add(resolveUri(ref, base));
			return { node: false, base };
		}
	}

	/** 判断以 `base` 为基准的 `ref` 是否因找不到目标而解析为 `false`。 */
	isUnresolved(ref: string, base: string): boolean {
		return this.unresolved.has(resolveUri(ref, base));
	}

	private find(ref: string, base: string): Resolved {
		const uri = resolveUri(ref, base);
		const doc = documentOf(uri);
		const fragment = uri.length > doc.length ? decodeURIComponent(uri.slice(doc.length + 1)) : "";
		const root = this.resources.has(doc) ? this.resources.get(doc) : this.load(doc);
		if (root === undefined) throw new Error(`Unresolved $ref ${ref} (no schema registered for ${doc})`);
		if (fragment === "") return { node: root, base: doc };
		if (fragment.startsWith("/")) return this.pointer(root, doc, fragment);
		const target = this.anchors.get(`${doc}#${fragment}`);
		if (target === undefined) throw new Error(`Unresolved $ref ${ref} (no anchor ${fragment} in ${doc})`);
		return { node: target, base: this.baseOf.get(target) ?? doc };
	}

	/** 判断 `node` 是否为 `base` 对应的模式资源的根节点。 */
	isResource(node: object, base: string): boolean {
		this.ensureIndexed();
		return this.resources.get(base) === node;
	}

	// 只遍历包含子模式的关键字。`enum`、`const` 和未知关键字里的 `$id` 不定义资源。
	private index(node: unknown, base: string): void {
		if (!isSchemaObject(node) || this.baseOf.has(node)) return;
		let b = base;
		// 草案 7 中只要有 `$ref`，包括 `$id` 在内的所有同级关键字都失效。
		const refOnly = this.draft === "7" && typeof node.$ref === "string";
		if (!refOnly && typeof node.$id === "string") {
			if (this.draft === "7" && node.$id.startsWith("#")) this.anchors.set(documentOf(b) + node.$id, node);
			else {
				const uri = resolveUri(node.$id, b);
				b = documentOf(uri);
				this.resources.set(b, node);
				if (uri.length > b.length + 1) this.anchors.set(uri, node);
			}
		}
		this.baseOf.set(node, b);
		if (refOnly) return;
		if (this.draft !== "7") {
			if (typeof node.$anchor === "string") this.anchors.set(`${b}#${node.$anchor}`, node);
			if (typeof node.$dynamicAnchor === "string") {
				this.anchors.set(`${b}#${node.$dynamicAnchor}`, node);
				this.dynamicAnchors.set(`${b}#${node.$dynamicAnchor}`, node);
			}
		}
		for (const key of SCHEMA_KEYWORDS) this.index(node[key], b);
		for (const key of MAP_KEYWORDS) {
			const map = node[key];
			if (isSchemaObject(map)) for (const k of Object.keys(map)) this.index(map[k], b);
		}
		for (const key of ARRAY_KEYWORDS) {
			const list = node[key];
			if (Array.isArray(list)) for (const s of list) this.index(s, b);
		}
	}

	private load(doc: string): JsonSchema | undefined {
		const schema = this.registry.get(doc);
		if (schema === undefined) return undefined;
		this.resources.set(doc, schema);
		this.index(schema, doc);
		return schema;
	}

	/** 按 JSON 指针逐段解码，只访问自有属性。经过含 $id 的子模式时更新后续引用的基准。 */
	private pointer(root: unknown, base: string, fragment: string): Resolved {
		let node = root;
		let b = base;
		for (const raw of fragment.split("/").slice(1)) {
			const key = raw.replace(/~1/g, "/").replace(/~0/g, "~");
			node =
				typeof node === "object" && node !== null && Object.hasOwn(node, key)
					? (node as SchemaObject)[key]
					: undefined;
			if (node === undefined) throw new Error(`Unresolved $ref #${fragment} in ${base}`);
			if (typeof node === "object" && node !== null) b = this.baseOf.get(node) ?? b;
		}
		return { node, base: b };
	}
}

const SCHEMA_KEYWORDS = [
	"additionalProperties",
	"propertyNames",
	"contains",
	"not",
	"if",
	"then",
	"else",
	"unevaluatedProperties",
	"unevaluatedItems",
	"additionalItems",
	"contentSchema",
	"items",
];

const MAP_KEYWORDS = ["properties", "patternProperties", "$defs", "definitions", "dependentSchemas", "dependencies"];

const ARRAY_KEYWORDS = ["allOf", "anyOf", "oneOf", "prefixItems", "items"];

/** 判断 `value` 是否为模式对象，排除布尔模式、数组和基本类型值。 */
export function isSchemaObject(value: unknown): value is SchemaObject {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 相对于 `base` 解析 `ref`。URN 等 URL 解析器不接受的基准仍支持纯片段引用。 */
export function resolveUri(ref: string, base: string): string {
	try {
		return new URL(ref, base).href;
	} catch {
		return ref.startsWith("#") ? documentOf(base) + ref : ref;
	}
}

/** 移除 `uri` 的片段部分。 */
export function documentOf(uri: string): string {
	const hash = uri.indexOf("#");
	return hash < 0 ? uri : uri.slice(0, hash);
}
