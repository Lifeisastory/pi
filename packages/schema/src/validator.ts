// compile() 将模式编译为 Validator。check 快速返回布尔值，errors 解释失败原因。

import type { Static } from "./builders.ts";
import { Coercer } from "./coerce.ts";
import { Compiler, RESTART } from "./compiler.ts";
import { Explainer } from "./explain.ts";
import type { Check, CompileOptions, JsonSchema, ParseResult, ValidationError } from "./types.ts";

/**
 * 将 `schema` 编译为 Validator。模式格式错误或 `$ref` 无目标时默认抛错，可用
 * `options.schemas` 注册外部文档。编译仅读取模式。指定 `coerce: true` 后还可转换和解析弱类型输入。
 */
export function compile<S extends JsonSchema>(
	schema: S,
	options: CompileOptions & { readonly coerce: true },
): CoercingValidator<Static<S>>;
export function compile<S extends JsonSchema>(schema: S, options?: CompileOptions): Validator<Static<S>>;
export function compile<S extends JsonSchema>(
	schema: S,
	options: CompileOptions = NO_OPTIONS,
): Validator<Static<S>> | CoercingValidator<Static<S>> {
	const check = compileCheck(schema, options);
	return options.coerce === true
		? new CoercingValidator(schema, options, check)
		: new Validator(schema, options, check);
}

const NO_OPTIONS: CompileOptions = Object.freeze({});

/** 已编译的模式，合法值的类型为 `T`。无法从模式推断时默认使用 `unknown`。 */
export class Validator<T = unknown> {
	/** 判断 `value` 是否有效。此函数不依赖验证器的调用上下文，可单独传递。 */
	readonly check: (value: unknown) => value is T;
	protected readonly schema: JsonSchema;
	protected readonly options: CompileOptions;
	private explainer: Explainer | undefined = undefined;

	constructor(schema: JsonSchema, options: CompileOptions, check: Check) {
		// 编译后的检查函数恰好能判断值是否符合模式的静态类型。
		this.check = check as (value: unknown) => value is T;
		this.schema = schema;
		this.options = options;
	}

	/**
	 * 每个未通过的关键字对应一项错误，合法值返回 `[]`。首次验证失败时才构建并缓存错误解释器。始终通过的输入无需承担这项开销。
	 */
	errors(value: unknown): ValidationError[] {
		if (this.check(value)) return [];
		this.explainer ??= new Explainer(compiler(this.schema, this.options), this.schema);
		return this.explainer.errors(value);
	}

	/**
	 * 将 check() 和 errors() 合并为一个结果。验证通过时返回 `value` 本身，否则返回错误。
	 *
	 * TypeBox 的 `Value.Parse` 在检查前还会克隆输入、填入默认值、转换类型并清除未声明的属性。
	 * 对于没有默认值或额外属性的合法输入，这些步骤不改变值。仅需严格验证时可用此方法。要转换输入，请启用
	 * `coerce: true` 并调用 `parse()`。
	 */
	validate(value: unknown): ParseResult<T> {
		return this.check(value) ? { ok: true, value } : { ok: false, errors: this.errors(value) };
	}
}

/** 启用 `coerce: true` 编译的验证器，还能将弱类型输入转换为模式期望的值。 */
export class CoercingValidator<T = unknown> extends Validator<T> {
	private coercer: Coercer | undefined = undefined;

	/**
	 * 按模式转换 `value`，例如将数字字符串转为数值、将 `"true"` 转为 `true`、将单值包装为单元素数组、
	 * 删除不允许为 null 的可选空值，或选取首个转换成功的联合分支。全部规则见 README，首次调用时才构建。
	 * 仅复制有变化的路径，不修改原值。无变化时返回原引用，无法转换的值保持原样。
	 */
	coerce(value: unknown): unknown {
		this.coercer ??= new Coercer(compiler(this.schema, this.options), this.schema);
		return this.coercer.coerce(value);
	}

	/** 先转换再检查 `value`。成功时返回转换结果，失败时返回对应的验证错误。 */
	parse(value: unknown): ParseResult<T> {
		return this.validate(this.coerce(value));
	}
}

function compileCheck(schema: JsonSchema, options: CompileOptions): Check {
	return compiler(schema, options).root();
}

// 大多数模式编译时无需跟踪动态作用域。遇到指向同名动态锚点的 $dynamicRef 才启用跟踪并重新编译。
function compiler(schema: JsonSchema, options: CompileOptions): Compiler {
	const plain = new Compiler(schema, options, false);
	try {
		plain.root();
		return plain;
	} catch (error) {
		if (error !== RESTART) throw error;
		return new Compiler(schema, options, true);
	}
}
