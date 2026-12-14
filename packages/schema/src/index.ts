// 无需 eval 即可验证 JSON Schema（草案 2020-12 和 7）。compile()
// 将模式一次性编译为普通闭包，构造器返回携带合法值类型信息的普通 JSON Schema 对象。

export {
	type Annotations,
	arr,
	type BigintBounds,
	bigint,
	bool,
	bytes,
	int,
	type LengthBounds,
	lit,
	map,
	type NumberBounds,
	nul,
	nullable,
	num,
	Optional,
	obj,
	oneOf,
	opt,
	type Properties,
	recursive,
	type Schema,
	type Static,
	type StaticObject,
	str,
	tuple,
	union,
	unknown,
	unsafe,
} from "./builders.ts";
export { deepEqual as equal } from "./checks.ts";
export type { Check, CompileOptions, FormatCheck, JsonSchema, ParseResult, ValidationError } from "./types.ts";
export { CoercingValidator, compile, Validator } from "./validator.ts";
