// 公开类型包括 compile() 接受的模式、编译选项以及验证失败时返回的错误。

/**
 * JSON Schema 可以是 `true`、`false` 或模式对象。模式可能来自工具定义、MCP
 * 服务器等未经信任的来源，compile() 会在读取每个关键字时检查实际值。
 */
export type JsonSchema = boolean | object;

/** 检查字符串 `value` 是否符合指定格式。 */
export type FormatCheck = (value: string) => boolean;

/** compile() 的配置选项。 */
export interface CompileOptions {
	/** 采用的草案版本，可选 "2020-12"（默认）或 "7"。 */
	readonly draft?: "2020-12" | "7";
	/**
	 * 格式名与检查函数的映射。省略时遵循草案 2020-12，将 `format` 视为注解。标准格式见
	 * `@earendil-works/pi-schema/formats`。
	 */
	readonly formats?: Readonly<Record<string, FormatCheck>>;
	/** 按 URI 注册模式文档，以便用 `$ref` 引用其他文档。 */
	readonly schemas?: Readonly<Record<string, JsonSchema>>;
	/** 为验证器增加 `coerce()` 和 `parse()` 以处理弱类型输入，见 README 的“类型转换”一节。 */
	readonly coerce?: boolean;
	/**
	 * 指定 `$ref` 没有目标时的处理方式，例如缺少定义或文档未注册到 `schemas`。默认值 `"throw"` 使
	 * compile() 抛错。`"reject"` 将引用编译为 `false`，只有该位置的值验证失败，错误为
	 * “unresolved reference”。
	 */
	readonly unresolvedRefs?: "throw" | "reject";
}

/** `parse()` 的结果。转换后验证通过则返回该值，否则返回转换后的验证错误。 */
export type ParseResult<T> =
	| { readonly ok: true; readonly value: T }
	| { readonly ok: false; readonly errors: ValidationError[] };

/** 一项验证错误，包括位置（JSON 指针，"" 表示值本身）、未通过的关键字和错误消息。 */
export interface ValidationError {
	readonly path: string;
	readonly keyword: string;
	readonly message: string;
}

/** compile() 读取的模式对象。允许任意关键字和任意值，使用时再检查。 */
export type SchemaObject = { readonly [keyword: string]: unknown };

/** 编译后返回布尔值的检查函数。 */
export type Check = (value: unknown) => boolean;
