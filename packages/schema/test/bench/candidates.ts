// 各验证库共用相同的基准测试接口，先编译模式再检查值。测试使用每个库最快的布尔检查路径，并像实际应用一样保留返回的对象。
// 通过 `npm run bench` 运行时会设置 ATA_NO_NATIVE=1。ata-validator
// 的可选原生插件仅服务于缓冲区 API，本测试的判定过程始终由 JavaScript 执行。

import { Validator as CfValidator } from "@cfworker/json-schema";
import { fromJsonSchema } from "@oh-my-pi/omptype";
import Ajv7Module from "ajv";
import Ajv2020Module from "ajv/dist/2020.js";
import draft07MetaSchema from "ajv/dist/refs/json-schema-draft-07.json" with { type: "json" };
import addFormatsModule from "ajv-formats";
import { Validator as AtaValidator } from "ata-validator";
import { Compile } from "typebox/compile";
import { ResetExternal, ResetFunctions } from "typebox/schema";
import { Settings } from "typebox/system";
import { compile, type FormatCheck, type JsonSchema } from "../../src/index.ts";
import { nativeCases, nativeZod, zodFromJsonSchema } from "./zod.ts";

/** 基准测试编译模式时使用的选项。 */
export interface PrepareOptions {
	readonly draft: "2020-12" | "7";
	readonly schemas?: Readonly<Record<string, JsonSchema>>;
	readonly formats?: Readonly<Record<string, FormatCheck>>;
	/** 模式来自 JSON-Schema-Test-Suite，供平时接收原生模式的库切换处理方式。 */
	readonly suite?: boolean;
}

/** 编译后的模式，包括布尔检查函数和库返回的对象（由调用方保持引用）。 */
export interface Prepared {
	readonly check: (value: unknown) => boolean;
	readonly validator: unknown;
}

/** 参与对比的验证库。 */
export interface Candidate {
	readonly name: string;
	readonly prepare: (schema: JsonSchema, options: PrepareOptions) => Prepared;
}

/** 当前进程是否像严格 CSP 环境一样禁止从字符串生成代码。 */
export const noEval = process.execArgv.includes("--disallow-code-generation-from-strings");

const piSchema: Candidate = {
	name: "pi-schema",
	prepare(schema, options) {
		const validator = compile(schema, options);
		return { check: validator.check, validator };
	},
};

// TypeBox 在模块级累加器中保留上一次构建结果。重置累加器以免不同模式共享构建状态。
function typeboxCompile(schema: JsonSchema, options: PrepareOptions, accelerate: boolean) {
	Settings.Set({ useAcceleration: accelerate });
	try {
		return Compile((options.schemas ?? {}) as never, schema as never);
	} finally {
		ResetFunctions();
		ResetExternal();
		Settings.Set({ useAcceleration: true });
	}
}

const typebox: Candidate = {
	name: noEval ? "typebox (no eval: interpreter)" : "typebox",
	prepare(schema, options) {
		const validator = typeboxCompile(schema, options, true);
		return { check: (v) => validator.Check(v), validator };
	},
};

const typeboxInterpreter: Candidate = {
	name: "typebox interpreter",
	prepare(schema, options) {
		const validator = typeboxCompile(schema, options, false);
		return { check: (v) => validator.Check(v), validator };
	},
};

const cfworker: Candidate = {
	name: "cfworker",
	prepare(schema, options) {
		const validator = new CfValidator(schema as never, options.draft, true);
		for (const [uri, remote] of Object.entries(options.schemas ?? {})) validator.addSchema(remote as never, uri);
		return { check: (v) => validator.validate(v).valid, validator };
	},
};

// omptype 首次调用 allows() 时用 new Function 编译。禁用 eval 后，
// 每个模式首次调用都会抛出 EvalError，后续改用解释器验证，因此基准测试会捕获这一次异常。
const omptype: Candidate = {
	name: noEval ? "omptype (no eval: interpreter)" : "omptype",
	prepare(schema) {
		const validator = fromJsonSchema(schema);
		if (noEval) {
			try {
				validator.allows(null);
			} catch (error) {
				if (!(error instanceof EvalError)) throw error;
			}
		}
		return { check: (v) => validator.allows(v), validator };
	},
};

// Ajv 的 CommonJS 模块通过 module.exports 和 `default` 两种方式导出类。
// 类型声明描述的是后者。
const Ajv2020 = Ajv2020Module.default;
const Ajv7 = Ajv7Module.default;
const addFormats = addFormatsModule.default;
type AjvInstance = InstanceType<typeof Ajv2020>;

// 和实际应用一样，每个草案各用一个 Ajv 实例。为 Ajv2020 补充 draft-07
// 元模式以便编译声明该草案的工具模式。用 strict: false 兼容为其他工具编写的模式，用 logger:
// false 避免在禁用 eval 导致编译失败时打印生成的代码。
function newAjv(draft: "2020-12" | "7", formats: boolean): AjvInstance {
	const options = { strict: false, validateFormats: formats, logger: false as const };
	const ajv = draft === "7" ? new Ajv7(options) : new Ajv2020(options);
	if (draft !== "7") ajv.addMetaSchema(draft07MetaSchema);
	if (formats) addFormats(ajv);
	return ajv;
}

const sharedAjv = new Map<string, AjvInstance>();

// Ajv 用 new Function 编译且没有解释器。禁用 eval 时，compile() 会抛出 EvalError。
const ajv: Candidate = {
	name: noEval ? "ajv (no eval: fails)" : "ajv",
	prepare(schema, options) {
		let instance: AjvInstance;
		if (options.schemas === undefined) {
			const key = `${options.draft} ${options.formats !== undefined}`;
			instance = sharedAjv.get(key) ?? newAjv(options.draft, options.formats !== undefined);
			sharedAjv.set(key, instance);
		} else {
			// 套件的不同分组会复用 $id，共享实例会拒绝重复标识符，因此每个模式都用新实例。
			instance = newAjv(options.draft, options.formats !== undefined);
			for (const [uri, remote] of Object.entries(options.schemas)) {
				// Ajv 自带元模式。以相同 id 重复注册会抛错。
				if (instance.getSchema(uri) === undefined) {
					try {
						instance.addSchema(remote as object, uri);
					} catch {
						// Ajv 已在另一个键下注册了此远程文档的 $id。
					}
				}
			}
		}
		const validator = instance.compile(schema as object);
		return { check: (v) => validator(v) as boolean, validator };
	},
};

// ata-validator 默认填入 `default` 值并断言 `format`。为与其他验证库一致，两项均关闭，
// 仅在格式测试中启用其自身的格式检查。该库只从 $schema 读取草案版本，需为缺少声明的草案 7 模式补上版本。
function ataValidator(schema: JsonSchema, options: PrepareOptions, engine: "interpreter" | undefined) {
	const declared =
		options.draft === "7" && typeof schema === "object" && !("$schema" in schema)
			? { $schema: "http://json-schema.org/draft-07/schema#", ...schema }
			: schema;
	return new AtaValidator(declared, {
		useDefaults: false,
		assertFormat: options.formats !== undefined,
		schemas: (options.schemas ?? {}) as Record<string, object>,
		logger: false,
		...(engine === undefined ? {} : { engine }),
	});
}

// 优先使用生成的代码，无法生成时回退到解释器。
const ata: Candidate = {
	name: noEval ? "ata (no eval: interpreter)" : "ata",
	prepare(schema, options) {
		const validator = ataValidator(schema, options, undefined);
		return { check: (v) => validator.isValidObject(v), validator };
	},
};

// 显式选择无需 eval 的闭包树解释器，适合处理外部提供的模式。
const ataInterpreter: Candidate = {
	name: "ata interpreter",
	prepare(schema, options) {
		const validator = ataValidator(schema, options, "interpreter");
		return { check: (v) => validator.isValidObject(v), validator };
	},
};

// 速度测试和样本集使用原生 Zod 模式，仅一致性套件使用 z.fromJSONSchema。Zod
// 的对象解析器会在允许时用 new Function 生成代码，受限时直接解析。用 safeParse 获取布尔结果。
const zod: Candidate = {
	name: noEval ? "zod (no eval: no JIT)" : "zod",
	prepare(schema, options) {
		const validator = options.suite
			? zodFromJsonSchema(schema, options.draft)
			: (nativeCases.get(schema) ?? nativeZod(schema as Record<string, unknown>));
		return { check: (v) => validator.safeParse(v).success, validator };
	},
};

/** 所有参测库，当前包排在首位。 */
export const candidates: readonly Candidate[] = [piSchema, typebox, ajv, ata, ataInterpreter, zod, cfworker, omptype];

/** 按名称索引参测库，包括禁用 eval 时 TypeBox 使用的解释器。 */
export const byName: ReadonlyMap<string, Candidate> = new Map(
	[...candidates, typeboxInterpreter].map((c) => [c.name.split(" (")[0], c]),
);
