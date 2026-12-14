# @earendil-works/pi-schema

用于构造和验证 JSON Schema，无需依赖，也不使用 `eval`。每个模式只编译一次，得到一组普通闭包。在严格的内容安全策略（CSP）下，验证速度也接近动态生成代码的验证器。

- 支持草案 2020-12 和 7。官方 [JSON-Schema-Test-Suite](https://github.com/json-schema-org/JSON-Schema-Test-Suite) 的 2223 项核心测试中有 2222 项通过。
- 构造器返回普通 JSON Schema，携带可接受值的类型信息。编译后的检查函数能将输入收窄到该类型。
- 错误路径使用 JSON 指针。属性缺失或未知时，路径直接指向对应属性。
- 验证过程不会修改模式，可使用冻结的模式对象。
- 最小化并经 gzip 压缩后体积为 8.5 KB，格式检查可按需导入。

## 安装

使用本分支时，请按[从源码启动](../../README.md#从源码启动)中的步骤配置工作区。

## 基本用法

```typescript
import { compile, int, obj, oneOf, opt, type Static, str } from "@earendil-works/pi-schema";

const Read = obj({
	path: str({ description: "文件路径", minLength: 1 }),
	offset: opt(int({ minimum: 1 })),
	mode: oneOf(["text", "binary"]),
});
type Read = Static<typeof Read>; // { path: string; mode: "text" | "binary"; offset?: number }

const read = compile(Read);
if (read.check(value)) value.path; // 此处 value 已收窄为 Read

read.errors({ offset: 0, extra: true });
// [
//   { path: "/path", keyword: "required", message: "missing" },
//   { path: "/mode", keyword: "required", message: "missing" },
//   { path: "/offset", keyword: "minimum", message: "expected >= 1" },
//   { path: "/extra", keyword: "additionalProperties", message: "unknown field" },
// ]
```

`Read` 是普通的 JSON Schema（`{ type: "object", properties: {...}, required: ["path", "mode"], additionalProperties: false }`），可直接用于工具定义或传给 `JSON.stringify`。`compile` 接受任意 JSON Schema，也可以编译其他方式创建的模式。

`check(value)` 是快速检查函数，返回布尔值，可以单独传递。对大多数模式，检查时无需分配内存。`errors(value)` 用于解释失败原因，值合法时返回 `[]`。解释器首次遇到错误时才创建，之后会复用，始终通过的输入无需承担这项开销。`validate(value)` 合并检查和解释，保留原始输入，返回 `{ ok: true, value }` 或 `{ ok: false, errors }`。

### 构造器

| 构造器 | 模式 | 类型 |
|---|---|---|
| `str({ minLength, maxLength, pattern, format })` | `{ type: "string", ... }` | `string` |
| `num({ minimum, maximum, exclusiveMinimum, exclusiveMaximum, multipleOf })`, `int(...)` | `{ type: "number" }`, `{ type: "integer" }` | `number` |
| `bool()`, `nul()`, `unknown()` | `{ type: "boolean" }`, `{ type: "null" }`, `{}` | `boolean`, `null`, `unknown` |
| `lit(value)` | `{ const: value }` | 字面量类型 |
| `oneOf(["a", "b"])` | `{ enum: [...] }` | `"a" \| "b"` |
| `obj({ a: str(), b: opt(num()) }, { open })` | 默认封闭，`open: true` 允许额外属性 | `{ a: string; b?: number }` |
| `arr(items, { minItems, maxItems, uniqueItems })` | `{ type: "array", items }` | `T[]` |
| `tuple([str(), num()])` | `prefixItems`, 不允许额外元素 | `[string, number]` |
| `map(value)` | `{ type: "object", additionalProperties: value }` | `Record<string, T>` |
| `union([...])` | `{ anyOf: [...] }` | 联合类型 |
| `nullable(schema)` | `{ anyOf: [schema, { type: "null" }] }` | `T \| null` |
| `bytes({ minLength, maxLength })` | `{ type: "bytes", ... }` | `Uint8Array` |
| `bigint({ minimum, maximum, exclusiveMinimum, exclusiveMaximum, multipleOf })` | `{ type: "bigint", ... }`, bigint 边界 | `bigint` |
| `unsafe<T>(schema)` | `schema` 原样返回（默认为 `{}`） | `T`, 不检查 |
| `recursive<T>(id, (self) => schema)` | `schema` 带有 `$id: id`，`self` 为 `{ $ref: id }` | `T` |

所有构造器都接受 `title`、`description`、`examples`、`deprecated` 和 `default`。其中 `default` 仅作注解，验证时不会填入默认值。

如果对象联合类型使用 `lit()` 属性标记各分支，检查和错误报告都会按标签选择分支，只执行选中的分支。

```typescript
const Block = union([obj({ kind: lit("text"), text: str() }), obj({ kind: lit("image"), width: int({ minimum: 0 }) })]);
compile(Block).errors({ kind: "video" });
// [{ path: "/kind", keyword: "anyOf", message: 'expected one of ["text","image"]' }]
```

TypeScript 无法从构造器推断递归类型，必须显式声明类型。同一模式下各递归模式的 `id` 必须唯一。

```typescript
type Tree = { name: string; children: Tree[] };
const Tree = recursive<Tree>("Tree", (self) => obj({ name: str(), children: arr(self) }));
```

`Static` 还可从 TypeBox 1.x 声明的类型结构推断静态类型，pi-schema 无需导入 TypeBox。支持 `String`、`Number`、`Integer`、`Boolean`、`Null`、`Literal`、`Array`、`Object`（含 `Type.Optional` 和 `Type.Readonly` 属性）、`Union`、`Record`、`Enum`、`Tuple`、`BigInt`、`Undefined`、`Unsafe`、`Unknown` 和 `Any` 等常见类型。例如，先声明 `const File = Type.Object({ path: Type.String() })`，再用 `Static<typeof File>` 即可得到 `{ path: string }`。其他 TypeBox 类型（如 `Intersect`、`Cyclic`、`Ref`）仅在其所在位置推断为 `unknown`。其他 JSON Schema 对象也推断为 `unknown`。

### 编译选项

```typescript
import { formats } from "@earendil-works/pi-schema/formats";

const validator = compile(schema, {
	draft: "7", // "2020-12"（默认）或 "7"
	formats, // 检查 `format`。省略时按照草案 2020-12 的规定仅将其视为注解
	schemas: { "https://example.com/point.json": point }, // 按 URI 注册 $ref 指向的外部文档
	unresolvedRefs: "reject", // 找不到目标的 $ref 拒绝该位置的值，默认设为 "throw"
	coerce: true, // 增加 coerce() 和 parse()，参见“类型转换”
});
```

`formats` 包括草案 2020-12 定义的全部格式（`date-time`、`email`、`uri`、`uuid`、`ipv6` 等），以及 TypeBox 和 ajv-formats 也支持的 `url` 和 `json-pointer-uri-fragment`。传入自己的映射表即可只检查部分格式，或增加自定义格式。

当 `$ref` 指向不存在的定义或尚未注册到 `schemas` 的文档时，编译默认抛错。设置 `unresolvedRefs: "reject"` 后，该引用被编译为 `false`，只有该位置上的值检查失败并报错 `unresolved reference <ref>`，其他部分仍正常工作。这适用于可能含有失效引用的外部模式，例如 MCP 服务器提供的模式。

### TypeBox 模式

TypeBox 1.x 模式符合 JSON Schema，可直接编译。

```typescript
import Type from "typebox";

const user = compile(Type.Object({ name: Type.String(), tags: Type.Array(Type.String()) }));
```

支持 TypeBox 的 `BigInt` 和 `Undefined`，详见[值的处理规则](#值的处理规则)。其他 JavaScript 特有类型（如 `Function`、`Symbol`）、细化规则和编解码器超出了 JSON Schema 的范围，当前不支持。

### 类型转换

使用 `compile(schema, { coerce: true })` 可以获得 `coerce()` 和 `parse()`，用于处理模型工具调用参数等弱类型输入。未指定该选项时，验证器不提供这两个方法。首次调用 `coerce()` 或 `parse()` 时才构建转换规则，`check` 不承担转换开销。

```typescript
const read = compile(Read, { coerce: true });

read.coerce({ path: "a.txt", offset: "10", mode: "text" }); // { path: "a.txt", offset: 10, mode: "text" }

const result = read.parse({ path: "a.txt", offset: "ten", mode: "text" });
if (result.ok) result.value.offset; // number
else result.errors; // [{ path: "/offset", keyword: "type", message: "expected integer, got string" }]
```

`coerce(value)` 返回转换后的值，仅复制发生变化的路径。无变化时返回 `value` 本身，不修改输入。没有适用规则的值保持原样。`parse(value)` 先转换再检查，成功时返回含转换结果的 `{ ok: true, value }`，失败时返回含转换后错误的 `{ ok: false, errors }`。

转换依次执行三轮。

1. **清理可选属性中的 null**。若可选属性为 `null` 且其模式不接受 `null`，则删除该属性，效果与省略相同。
2. **按模式结构转换**。规则移植自 TypeBox 1.3.27 的 `Value.Convert`，按顺序选用首个适用的 JSON Schema 关键字。遇到 `$ref` 则跟随引用，`const` 和 `enum` 选择输入可转换成的成员。对 `anyOf` 或 `oneOf`，任一分支接受原值时保留原值，否则按顺序选择首个转换后能被整个模式接受的结果。`allOf` 依次应用每个成员的转换规则。之后按 `type` 处理。
   - `string` 将数值、布尔值转为对应文本，将 `null` 转为 `"null"`。
   - `number` 转换数字字符串（`""` 为 0），将 `"true"`、`"false"` 和布尔值转成 1 或 0，将 `null` 转成 0。
   - `integer` 使用 `number` 的规则后截断小数部分（`"3.5"` 和 `3.5` 均变为 3）。
   - `boolean` 接受不区分大小写的 `"true"`、`"false"` 以及 `"1"`、`"0"`、1 和 0，将 `null` 转成 `false`。
   - `null` 接受 `"null"`、`"undefined"`、`""`、`"0"`、0 和 `false`。
   - `bigint` 接受 `"12"` 和 `"12n"` 等整数字符串，截断 `"12.9"` 等小数字符串和数值，将 `"true"`、`"false"` 和布尔值转成 1n 或 0n，将 `null` 转成 0n。
   - `undefined` 接受 `"undefined"`、`"null"`、`""`、`"0"`、0、0n、`false` 和 `null`。
   - `array` 先把单个值包装为单元素数组，再逐项转换。元组（`prefixItems` 或 `items` 数组）只转换已有元素，不包装单值。
   - `object` 按 `properties`、`patternProperties` 或 `additionalProperties` 转换每个属性。
3. **按类型转换基本类型值**。参照 Ajv 的 `coerceTypes` 处理第二轮未覆盖的情况，如 `["integer", "null"]` 这样的类型数组。数字字符串和布尔值可转为数值，`"true"`、`"false"`、1 和 0 可转为布尔值，数值和布尔值可转为字符串。`""`、0 和 `false` 可转为 `null`，反向转换也成立。值已符合类型数组中任一类型时保持不变。

第二轮与第三轮规则冲突时，以第二轮为准。例如必填字符串收到 `null` 时得到 `"null"`，不会得到空字符串。联合分支依次转换，首个结果被接受后即停止。若联合节点本身也声明了属性，每个候选值在检查前还要转换这些属性。通过 `$ref` 构造的树等递归模式遇到无法转换的值时保留原值，由 `check` 报错。单次调用中会复用 `$ref` 的处理结果，避免在递归联合类型的各分支重复转换同一个子节点或重复解释其错误。

第一轮也会清理 `properties`、`patternProperties` 和 `additionalProperties` 的值内部不允许为 null 的可选属性。但不会直接删除匹配正则表达式的键或额外的键。草案 7 中超出 `items` 数组的项（`additionalItems`）在三轮中都不参与转换。

### 值的处理规则

- 可选属性为 `undefined` 时视为缺失，与 TypeBox 一致。必填属性设为 `undefined` 时，若其模式接受 `undefined`（如含 `Type.Undefined()`，或者使用 `Type.Unknown()`、`Type.Any()`）则有效，否则报告缺失。
- `{ type: "bytes", minLength, maxLength }` 匹配长度在给定范围内的 `Uint8Array`。这是为无需经过 JSON 的值提供的扩展。
- `{ type: "bigint" }`（TypeBox 的 `Type.BigInt`）匹配 `bigint`。与 TypeBox 一致，`minimum`、`maximum`、`exclusiveMinimum`、`exclusiveMaximum` 和 `multipleOf` 同时适用于 number 和 bigint，边界也可为任一类型。
- `{ type: "undefined" }`（TypeBox 的 `Type.Undefined`）匹配 `undefined`。
- `equal(a, b)` 按 `const`、`enum` 和 `uniqueItems` 使用的 JSON 相等规则比较值，对应 TypeBox 的 `Value.Equal`。

## 支持的关键字

- 支持草案 2020-12 和 7 的所有验证关键字，包括草案 7 的 `dependencies` 以及配合 `additionalItems` 使用的 `items` 数组。
- 支持 `$id`、`$anchor`、`$ref`（本地、按锚点、相对及远程引用）、`$dynamicRef` 和 `$dynamicAnchor`。
- 支持 `unevaluatedProperties` 和 `unevaluatedItems`。
- `pattern` 和 `patternProperties` 采用带 `u` 标志的 ECMAScript 正则表达式。
- 暂不支持通过元模式启用或禁用词汇表（`$vocabulary`），也不支持规范中可选的 `contentMediaType` 和 `contentEncoding` 断言以及草案 2019-09 的 `$recursiveRef`。

## 基准测试

以下数据来自 i9-13900 单核上运行的 Node 24.4.1。参与对比的库及版本如下。

- ata-validator 1.61.3，分别测试生成代码的方式和由 `engine: "interpreter"` 显式选择的无 eval 解释器。
- Ajv 8.20.0，格式测试搭配 ajv-formats 3.0.1。
- Zod 4.6.7，速度、初始化和内存测试使用原生 Zod 模式，一致性测试使用 `z.fromJSONSchema`。
- TypeBox 1.3.27。
- @cfworker/json-schema 4.1.1。
- @oh-my-pi/omptype 18.13.3，通过 `fromJsonSchema` 调用。

| 测试套件（通过数） | pi-schema | ata | ata 解释器 | Ajv | Zod | TypeBox | cfworker | omptype |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 草案 2020-12 核心 (1,298) | 1,297 | 1,298 | 1,298 | 1,236 | 693 | 1,276 | 1,249 | 863 |
| 草案 7 核心 (925) | 925 | 925 | 925 | 917 | 632 | 924 | 918 | 659 |
| 草案 2020-12 格式（895），启用格式检查 | 895 | 814 | 814 | 750 | 412 | 895 | 740 | 412 |

| 检查合法值 | pi-schema | ata | ata 解释器 | Ajv | Zod | TypeBox | cfworker | omptype |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 包含带标签联合类型的嵌套对象 | 410 ns | 180 ns | 836 ns | 627 ns | 1.3 µs | 475 ns | 43 µs | 730 ns |
| 5 种消息的联合类型 | 86 ns | 37 ns | 212 ns | 70 ns | 297 ns | 95 ns | 11 µs | 96 ns |
| 工具模式（read） | 31 ns | 10 ns | 41 ns | 13 ns | 41 ns | 9 ns | 2.0 µs | 9 ns |
| 含 `$ref` 的 MCP 工具模式 | 161 ns | 64 ns | 314 ns | 136 ns | 927 ns | 87 ns | 15 µs | 1.9 µs |
| 含 `$ref` 的递归模式 | 755 ns | 307 ns | 1.9 µs | 378 ns | 2.7 µs | 1.2 µs | 41 µs | 7.5 µs |

| 检查合法值，禁用 eval（严格 CSP） | pi-schema | ata | ata 解释器 | Ajv | Zod | TypeBox | cfworker | omptype |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 包含带标签联合类型的嵌套对象 | 411 ns | 1.6 µs | 844 ns | 失败 | 3.4 µs | 44 µs | 44 µs | 2.7 µs |
| 5 种消息的联合类型 | 87 ns | 396 ns | 209 ns | 失败 | 652 ns | 10 µs | 11 µs | 501 ns |
| 含 `$ref` 的 MCP 工具模式 | 164 ns | 484 ns | 326 ns | 失败 | 2.0 µs | 39 µs | 13 µs | 2.2 µs |
| 含 `$ref` 的递归模式 | 746 ns | 2.8 µs | 1.9 µs | 失败 | 7.3 µs | 130 µs | 42 µs | 9.0 µs |

| 开销 | pi-schema | ata | ata 解释器 | Ajv | Zod | TypeBox | cfworker | omptype |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 编译新模式 | 20 µs | 4.9 µs | 1.3 µs | 1.4 ms | 151 µs | 210 µs | 22 µs | 28 µs |
| 首次检查 | 0.8 µs | 335 µs | 87 µs | 195 µs | 466 µs | 41 µs | 7.1 µs | 109 µs |
| 3200 个不同模式的内存占用 | 7.1 MB | 36.0 MB | 51.3 MB | 59.7 MB | 170.8 MB | 54.7 MB | 7.6 MB | 19.9 MB |
| 打包体积，最小化并经 gzip 压缩 | 8.5 KB | 134.0 KB | 134.0 KB | 39.7 KB | 24.4 KB | 35.2 KB | 5.8 KB | 38.8 KB |

禁止动态生成代码时，各库的行为如下。

- **ata** 自动回退到解释引擎。实测自动回退比显式选择 `engine: "interpreter"` 更慢。
- **Ajv** 无法编译，`compile()` 抛出 `EvalError`。
- **Zod** 检测到限制后直接解析对象。
- **TypeBox** 回退到解释器。
- **omptype** 对每个模式抛出一次 `EvalError`，随后通过解释器验证。

ata、Zod 和 omptype 在首次检查时编译模式，因此编译成本计入首次检查耗时。ata 的浏览器包测试禁用了代码拆分。启用拆分后，首次加载约 53 KB，之后另加载约 76 KB 的生成器模块。

Zod 使用独立的模式体系，因此测试方法有以下差异。

- **速度、初始化和内存**。用原生 Zod 模式（`z.strictObject`、`z.discriminatedUnion`、`z.lazy`）表达相同的约束，通过 `.describe()` 保留样本描述，用 `safeParse` 验证。其他库直接接收 JSON，Zod 的内存数据还包括构建模式的开销。去掉描述后为 131 MB。
- **一致性测试**。通过仍带有实验性质的 `z.fromJSONSchema` 导入。该接口拒绝 `unevaluatedProperties`、`unevaluatedItems`、`dependentSchemas`、`dependentRequired`、`if`/`then`/`else`、`not` 和所有非本地 `$ref`。被拒模式下的测试全部计为失败，涉及草案 2020-12 的 1298 项核心测试中的 405 项，以及草案 7 的 925 项中的 107 项。
- **打包体积**。采用 Zod 文档建议的 `import * as z from "zod"`。具名导入 `import { z }` 会保留所有语言包（gzip 后约 90 KB）。引入 `z.fromJSONSchema` 后为 40.0 KB，`zod/mini` 约为 6 KB。

对仅含简单类型的扁平对象，pi-schema 每次检查耗时 13 至 80 纳秒，TypeBox 为 7 至 15 纳秒。禁用代码生成时，用列表中的属性名读取一个属性就需要数纳秒。

### 复现测试

在 `packages/schema` 中运行 `npm run bench` 约需 12 分钟。每个库均使用其最快的布尔检查路径（ata 使用 `isValidObject()`），并保留库返回的对象。ata 设置了 `ATA_NO_NATIVE=1`，因为可选的原生插件只服务于缓冲区 API。脚本位于 `test/bench/`。

- **一致性**。每个库都运行仓库收录的测试套件，并获得所需的远程文档和元模式。Zod 使用的 `z.fromJSONSchema` 不接受远程文档。ata 只读取 `$schema` 来确定草案版本，因此为没有该字段的草案 7 模式补上声明。关闭 ata 默认启用的 `useDefaults` 和 `assertFormat`，以便与其他库对齐。只在格式测试中启用各库自身的格式检查。
- **速度**。使用实际场景的模式，预热后测量每次检查耗时（纳秒）。共 15 轮，每轮轮换各库的执行顺序，结果取中位数。
- **禁用 eval 后的速度**。测试方式相同，另加 `--disallow-code-generation-from-strings` 参数。
- **初始化**。测量对 1000 个新模式的编译和首次检查耗时。
- **内存**。每个库使用独立进程，编译 3200 个不同的工具类模式并对每个模式检查 3 次。
- **体积**。使用 esbuild 将验证所需的模块打包为浏览器版本，进行最小化和 gzip 压缩。

### 构建时生成代码

Ajv（`ajv/dist/standalone`）和 ata（`ata build`、`ata compile`、`toStandaloneModule()`）也能在应用构建时生成验证代码。应用只需导入普通模块，无需在运行时动态执行字符串，在严格 CSP 下也能达到生成代码的检查速度。由于使用条件不同，基准测试未纳入这种方式。

- **每个模式都要参与构建**。构建应用时必须知道全部模式，因此无法用这种方式验证运行时才获得的模式，例如 MCP 服务器、扩展和用户输入提供的模式。
- **每个模式都有独立的生成代码**。针对同一批 3200 个模式另行测量，结果如下。
  - Ajv 每个模式构建耗时 1.8 毫秒，生成 8.9 KB JavaScript。
  - ata 每个模式耗时 1.1 毫秒，生成 13 KB 代码。仅打包 `isValid` 导出并经 gzip 压缩后为 0.3 至 0.8 KB。
  - 导入全部 3200 个生成的验证器时，Ajv 占用 40 MB 堆内存（单模块），ata 占用 68 MB（每个模式一个模块）。

pi-schema 在运行时编译，每个模式约需 25 微秒，无需生成代码，既能处理构建时已知的模式，也能处理之后收到的模式。

## 开发

包内的 `npm test` 会运行官方套件（草案 2020-12 和 7，包括可选测试与格式测试，位于 `test/fixtures/`）和本包自己的测试。

格式检查改编自 TypeBox 1.3.27（MIT），许可证见 `THIRD_PARTY_NOTICES/`。
