# @earendil-works/pi-telemetry

为 Pi 各包提供不依赖特定遥测后端的遥测接口和带类型约束的模式工具。

主要功能如下。

- 基于回调的 `TelemetryContext` 和 `TelemetrySpan` 接口，显式传递上下文。
- 可共享的空操作上下文 `NOOP_TELEMETRY_CONTEXT`。
- 通过不透明载体跨进程传播上下文，并建立追踪片段之间的链接。
- 计数器、双向计数器、直方图以及带类型约束的指标模式。
- 内存参考实现 `InMemoryTelemetryContext`。
- 可序列化的模式定义，可据此推断 TypeScript 类型。
- 无需遥测后端，不内置导出器，也不在全局维护当前追踪片段。

应用可以使用内存参考实现，或为 OpenTelemetry、Sentry、日志系统及其他后端提供适配器。Pi 各包显式传递遥测上下文，并分别定义各自的业务模式。

## 目录

- [安装](#安装)
- [遥测概念](#遥测概念)
- [核心上下文 API](#核心上下文-api)
- [适配器约定](#适配器约定)
- [上下文传播与片段链接](#上下文传播与片段链接)
- [指标](#指标)
  - [带类型约束的指标模式](#带类型约束的指标模式)
- [空操作上下文](#空操作上下文)
- [内存参考适配器](#内存参考适配器)
- [遥测数据存储](#遥测数据存储)
- [适配器一致性测试](#适配器一致性测试)
- [带类型约束的模式](#带类型约束的模式)
  - [开始属性与结束属性](#开始属性与结束属性)
- [模式元数据](#模式元数据)
- [接入 Pi 各包](#接入-pi-各包)
- [安全与可移植性](#安全与可移植性)
- [API 参考](#api-参考)
- [开发](#开发)
- [许可证](#许可证)

## 安装

使用本分支时，请按[从源码启动](../../README.md#从源码启动)中的步骤配置工作区。

## 遥测概念

遥测记录程序运行过程中发生的操作。本包使用追踪片段、属性、事件、状态和显式上下文来描述这些操作。

| 概念 | 含义 |
|---|---|
| **追踪片段（span）** | 一次操作的计时记录，如加载账户或发起 AI 请求。操作开始前启动片段，操作完成时结束。 |
| **父片段与子片段** | 一项操作可包含多个子操作。例如一个请求可以包含缓存查找和数据库查询。这些片段组成一棵树，展示时间花在何处。 |
| **属性（attribute）** | 描述操作及其结果的键值对，例如 `provider: "openai"`、`cache.hit: true` 或 `item_count: 12`。 |
| **事件（event）** | 在片段内某一时刻发生的具名事件，如 `retry.scheduled` 或 `cache.lookup`。事件没有持续时间，但可带有自己的属性。 |
| **状态（status）** | 操作结果为 `ok` 或 `error`。错误状态可附带错误名称和消息。 |
| **上下文（context）** | 标识新操作在片段树中位置的句柄。从某个上下文启动的片段会成为它的子片段。 |

例如，加载账户时可以记录以下信息。

```text
example.account.load                         追踪片段
├─ 属性：account.id=123, found=true          片段的信息
├─ 事件：example.cache.lookup                片段执行期间发生的事件
│  └─ 属性：cache.hit=false                  事件的信息
└─ 状态：ok                                  最终结果
```

追踪片段只用于诊断，业务状态应单独维护。适配器负责将通用概念映射到 OpenTelemetry、Sentry、日志系统或其他后端的对应概念。

## 核心上下文 API

`TelemetryContext` 为回调启动一个片段。回调收到的 `TelemetrySpan` 也可作为子片段的显式父上下文。上下文可选提供适配器的 `metrics?: TelemetryMetrics` 和 `propagation?: TelemetryPropagation` 能力，子片段和提取的父上下文都保留这些能力。宿主应用持有 `TelemetryContext` 适配器并通过它启动根片段。调用上下文与 pi-ai 请求选项只传递 `TelemetrySpan`。仅实现 `startSpan()` 的追踪适配器也符合接口要求。

```typescript
import {
  NOOP_TELEMETRY_CONTEXT,
  type TelemetryContext,
} from '@earendil-works/pi-telemetry';

async function loadAccount(
  accountId: string,
  telemetryContext: TelemetryContext = NOOP_TELEMETRY_CONTEXT,
) {
  return telemetryContext.startSpan(
    {
      name: 'example.account.load',
      attributes: { 'example.account.id': accountId },
    },
    async (span) => {
      const account = await readAccount(accountId);
      span.setAttributes({ 'example.account.found': account !== undefined });
      return account;
    },
  );
}
```

将回调收到的片段传给下层操作，即可明确建立父子关系。

```typescript
return telemetryContext.startSpan({ name: 'example.parent' }, async (parentSpan) => {
  return parentSpan.startSpan({ name: 'example.child' }, async (childSpan) => {
    childSpan.addEvent('example.cache.lookup', { 'example.cache.hit': true });
    return performWork();
  });
});
```

此接口没有公开的 `end()` 方法。`startSpan()` 管理片段的结束时机，直到回调返回或返回的 Promise 兑现或被拒绝，片段才结束。若业务用普通返回值表示预期失败，请显式设置状态。

```typescript
return telemetryContext.startSpan({ name: 'example.save' }, async (span) => {
  const result = await save();
  if (!result.ok) {
    span.setStatus({
      status: 'error',
      error: { name: 'SaveError', message: result.reason },
    });
  }
  return result;
});
```

## 适配器约定

适配器实现 `TelemetryContext`，负责将通用 API 接到具体后端。接口信任具有正确类型的输入，未规定非法输入的处理方式。适配器无需验证输入，也无需吞掉自身或后端抛出的异常。

适配器应遵守以下回调与记录约定。

- 创建子片段后同步调用回调，且只调用一次。
- 在上下文、子片段、提取的父上下文和不再记录数据的回退片段上保留已实现的指标与传播能力。
- 原样传递回调的返回值和拒绝原因。回调同步抛出异常时，返回以同一个异常为拒绝原因的 Promise。
- 若回调返回 Promise，在其兑现或被拒绝后才结束后端的原生片段。
- 未显式设置状态时，正常完成记为 `ok`，抛出异常或 Promise 被拒绝记为错误。
- 多次调用 `setStatus()` 时以最后一次为准。
- 合并多次 `setAttributes()` 的结果，同名属性以后写入的已定义值为准，忽略 `undefined`。
- 同步执行记录方法。
- 片段结束后忽略后续记录调用。

适配器可以在内部启用后端原生的隐式上下文来支持自动埋点。Pi 代码始终通过 `TelemetryContext` 参数传递父上下文。导出器缓冲、刷新、采样、后端 ID 和后端专用的上下文对象都由适配器管理。可用[适配器一致性测试](#适配器一致性测试)验证这些外部可观察的行为。

## 上下文传播与片段链接

适配器还可实现 `TelemetryPropagation`。通过 `context.propagation` 暴露该能力后，调用方即可使用现有上下文注入或提取追踪信息。根上下文、片段和提取的父上下文共享适配器提供的同一个能力对象。

```typescript
interface TelemetryPropagation {
  inject(context: TelemetryContext): TelemetryCarrier | undefined;
  extract(carrier: TelemetryCarrier | undefined): TelemetryContext;
}
type TelemetryCarrier = Record<string, string>;
```

载体是不透明的字符串映射，可通过 JSON 安全传输。适配器自行决定其格式，可容纳 W3C 的 `traceparent` 和 `tracestate` 字段，但不强制使用。传输层只发送载体，不传输上下文或片段本身。

```typescript
const caller = new InMemoryTelemetryContext();
const provider = new InMemoryTelemetryContext();
await caller.startSpan({ name: 'rpc.client' }, async (span) => {
  const wire = JSON.stringify(caller.inject(span));
  await provider.extract(JSON.parse(wire)).startSpan(
    { name: 'rpc.server' },
    (serverSpan) => handleRequest(serverSpan),
  );
});
```

注入时返回独立的载体副本，根上下文、空操作上下文和不支持的上下文返回 `undefined`。提取时返回由接收方管理的父上下文。载体缺失或无法识别时，回退到适配器的根上下文。提取只检查必需键是否对应字符串值。标识符按不透明字符串处理，无需验证格式。两个方法均同步执行。追踪元数据只用于诊断，不得用于授权。载体大小应由传输边界限制。

链接可以在不改变父子关系的前提下关联不同操作。创建片段时已知目标，可通过 `SpanOptions.links` 指定链接。片段启动后则可调用 `span.addLink()`。

```typescript
await telemetry.startSpan(
  { name: 'activation', links: [{ context: firstGetter, attributes: { reason: 'trigger' } }] },
  async (activation) => {
    laterGetter.addLink({ context: activation });
    await activate();
  },
);
```

链接目标为 `TelemetryContext` 句柄，包括片段和提取的远程父上下文。建立远程链接前先调用 `adapter.extract(carrier)`。目标片段结束后仍能被链接或注入载体。作为链接来源的片段结束后会忽略 `addLink()`。链接按顺序追加，复制属性，跳过根上下文、空操作上下文和不支持的上下文。带类型约束的片段启动函数也允许回调调用 `addLink()`。若要在创建时设置链接，请使用底层 `startSpan()` API。

`NOOP_TELEMETRY_PROPAGATION` 忽略所有参数。注入返回 `undefined`，提取返回 `NOOP_TELEMETRY_CONTEXT`。

## 指标

同一个适配器可以同时实现 `TelemetryMetrics`、`TelemetryContext` 和 `TelemetryPropagation`，应用只需配置一次。通过 `context.metrics` 暴露共享指标能力后，子片段也可直接使用它。这样嵌套的模型调用无需额外配置就能记录指标。内存适配器还直接提供创建指标工具的工厂方法。

```typescript
const bytes = telemetry.counter('network.bytes', {
  description: '编码后的 WebSocket 字节数', unit: 'By',
});
bytes.add(encodedSize, { direction: 'out' });

const active = telemetry.upDownCounter('calls.active');
active.add(1);
active.add(-1);

const duration = telemetry.histogram('call.duration', {
  unit: 'ms', boundaries: [1, 10, 100, 1000],
});
duration.record(elapsedMs, { method: 'read' }, currentSpan);
```

工厂方法接受指标名称和可选的 `InstrumentOptions`（`description`、`unit`）。直方图还接受 `HistogramOptions.boundaries`，调用方应提供有限且严格递增的分桶边界。后端负责聚合，可按需转换这些建议值。所有测量值必须有限，计数器增量必须非负，双向计数器和直方图允许带符号的值。直方图的 `record(value, attributes?, context?)` 可通过上下文将某次测量关联到一个片段，形成样例（exemplar）。计数器的 `add(value, attributes?)` 不接受上下文参数。

工厂和记录方法均同步运行，并信任类型正确的输入。适配器无需验证测量值、元数据、属性或分桶边界，接口未规定错误输入的行为。`NOOP_TELEMETRY_METRICS` 返回共享且冻结的空操作指标工具，直接丢弃测量值。只记录业务代码已经获得的值，不要为遥测额外序列化数据或执行测量。

仅使用低基数属性，即取值范围有限的属性，例如方向或方法。请勿使用请求 ID、用户 ID、提示词或任意路径。底层接口允许任意属性名，因此这项策略应由埋点代码执行，不能依赖特定后端的推断。

### 带类型约束的指标模式

`TelemetrySchemaDefinition.metrics` 可以声明指标名称、种类、元数据以及必填和可选属性。`createTypedMetrics()` 组合一个或多个模式，在编译期拒绝重复的指标名称、错误的指标种类、未知属性以及缺少必填属性的调用。

```typescript
const schema = defineTelemetrySchema({
  version: 1,
  spans: {},
  metrics: {
    'network.bytes': {
      kind: 'counter', description: '编码后的字节数', unit: 'By',
      attributes: {
        direction: {
          type: 'string', required: true, values: ['in', 'out'],
          description: '方向', cardinality: 'low',
        },
      },
    },
  },
} as const);

const metrics = createTypedMetrics(telemetry, [schema]);
metrics.counter('network.bytes').add(encodedSize, { direction: 'out' });
```

指标种类通过 `kind: 'counter' | 'upDownCounter' | 'histogram'` 声明，仅直方图可以声明 `boundaries`。指标属性与片段采用相同的标量和数组定义，但不接受 `cardinality: 'high'`。即便省略基数注解，也须遵守低基数要求。指标辅助函数会在运行时读取并保存模式中的指标元数据，片段启动函数则仅在编译时使用模式。两者均不在运行时验证属性。

`InMemoryTelemetryContext.getMetrics()` 按记录顺序返回独立的 `RecordedTelemetryMeasurement` 快照。每项包含 `kind`、`name`、可选的 `description`、`unit` 和 `boundaries`、测量值 `value`、复制的 `attributes`，以及载体形式的样例上下文 `context` 或 `null`。这里保存逐次测量的日志，不做计数或分桶聚合，也没有存储上限。测量时间只在内部保存，供存储查询使用，快照中不包含时间。

## 空操作上下文

遥测可选时可使用 `NOOP_TELEMETRY_CONTEXT`。

```typescript
import { NOOP_TELEMETRY_CONTEXT } from '@earendil-works/pi-telemetry';

const result = await NOOP_TELEMETRY_CONTEXT.startSpan(
  { name: 'example.operation' },
  () => runOperation(),
);
```

空操作上下文遵循以下行为。

- 同步调用回调。
- 原样传递返回值和异步拒绝原因。若回调同步抛出异常，返回以同一个异常为拒绝原因的 Promise。
- 所有调用共用一个冻结的空操作片段，嵌套片段也一样。
- 根上下文和片段均提供 `NOOP_TELEMETRY_METRICS` 与 `NOOP_TELEMETRY_PROPAGATION`。
- 不读取或保留名称、属性、事件和状态。

## 内存参考适配器

`InMemoryTelemetryContext` 是不依赖后端的参考实现，适合测试、本地诊断，以及只需在当前进程中采集数据且不需要导出器的应用。

```typescript
import { InMemoryTelemetryContext } from '@earendil-works/pi-telemetry';

const telemetry = new InMemoryTelemetryContext();

await telemetry.startSpan(
  { name: 'example.operation', attributes: { input: 'demo' } },
  async (span) => {
    span.addEvent('example.started');
    span.setAttributes({ output_count: 3 });
  },
);

console.log(telemetry.getSpans());
```

`getSpans()` 按片段开始顺序返回独立快照。每个 `RecordedTelemetrySpan` 包含确定性的数字 ID、本地父片段 ID、载体形式的 `context` 和 `parentContext` 快照、有序的 `links`、合并后的属性、有序事件、最终状态、是否已结束以及确定性的结束序号。标准化快照不包含时间戳。父片段位于远程时，`parentId` 为 `null` 而 `parentContext` 有值。根片段的两者均为 `null`。每个 `RecordedTelemetryLink` 包含目标载体和链接属性的副本。

此适配器用自己的轻量载体编解码方式实现 `TelemetryPropagation`。载体包含记录器唯一的作用域标识、确定性的数字片段 ID 和继承的调用链 ID。它可以经 JSON 序列化和反序列化后跨独立进程使用，无需共享注册表。载体键名属于实现细节，其他适配器不应将其视为公共传输协议。

该适配器可以作为普通的 `TelemetryContext` 使用，但数据仅保存在进程内且没有容量上限。每次测试或每个独立记录范围应创建新实例。除非调用方的数据策略允许，否则不要采集敏感属性。

## 遥测数据存储

`TelemetryStore` 将查询与记录分开。本分支提供 `InMemoryTelemetryContext` 实现。上游的 `@earendil-works/chord/telemetry-sqlite` 也实现了该接口，但未包含在本分支中。

- `findTraces(query?)` 返回本地存储的各条调用链及其全部已存片段，按调用链开始时间从新到旧排序。支持按最早存储片段的 `name`、包含边界的 `startMin` 和 `startMax`、`errors: true` 以及标量 `attributes` 筛选。调用链中只要有同一个片段同时匹配全部指定属性即可。默认每页 20 条调用链，用相同的筛选条件和返回的不透明 `cursor` 续查。开始时间相同时按调用链 ID 排序。
- `getTrace(traceId)` 返回对应的调用链，找不到时返回 `undefined`。
- `findMetrics({ name, startMin?, startMax?, attributes? })` 返回包含次数、总和、最小值和最大值的指标记录。时间范围按区间起点筛选，包含两端。内存适配器将每次原始测量映射为所在十秒区间内计数为 1 的一行。上游 SQLite 实现则按时间序列和区间聚合。

只返回已结束的片段。调用链 ID 采用根片段的全局唯一 ID（`<记录器 UUID>:<计数值>`），随父片段标识传播。存储只返回本地可用的片段，因此远程或已过期的父片段可能缺失，子片段也可能在父片段结束前出现。跨页请求不共享快照，延迟结束的片段和数据保留策略都可能改变最早存储的片段。上游 SQLite 实现读取已提交的行，不会隐式刷新。

`StoredSpan` 的 `startedMs` 和 `endedMs` 是自 Unix 纪元起的毫秒数，事件的 `timeMs` 为相对片段开始的偏移量。链接同时携带目标的 `traceId` 和 `spanId`。时长通过单调时钟计算，各进程的系统时间可能存在偏差。合并多个存储的片段时按调用链 ID 分组，按父子关系建立树结构，不要根据时间戳的包含关系推断层级。

渲染功能通过独立子路径导出，不会进入根入口的依赖图。

```typescript
import { renderTrace } from '@earendil-works/pi-telemetry/render';

const page = await telemetry.findTraces({ errors: true, limit: 10 });
for (const trace of page.traces) console.log(renderTrace(trace.spans));
```

`renderTrace()` 接收存储的片段，按 ID 去重，将找不到父片段的节点视为根，并输出属性、时长、状态、事件偏移量和跨调用链链接。渲染时不会沿链接查找目标，也不会查询存储。

## 适配器一致性测试

`@earendil-works/pi-telemetry/testing` 导出按组组织的一致性用例，可在不同的测试运行器中使用。每个用例通过测试夹具获得新的上下文，并将后端已结束的片段转换为标准化的 `RecordedTelemetrySpan` 快照。

```typescript
import {
  createTelemetryAdapterConformance,
  type TelemetryAdapterFixture,
} from '@earendil-works/pi-telemetry/testing';
import { describe, it } from 'vitest';

const conformance = createTelemetryAdapterConformance(async () => {
  const adapter = createMyTelemetryAdapter();
  return {
    context: adapter.context,
    getSpans: async () => adapter.normalizedSpans(),
    async [Symbol.asyncDispose]() {
      await adapter.close();
    },
  } satisfies TelemetryAdapterFixture;
});

for (const group of new Set(conformance.map((testCase) => testCase.group))) {
  describe(group, () => {
    for (const testCase of conformance.filter((candidate) => candidate.group === group)) {
      it(testCase.name, () => testCase.run());
    }
  });
}
```

测试套件会检查根上下文、子片段、提取的父上下文和空操作片段是否共享同一个能力对象，检查回调是否同步执行且只调用一次，返回值和拒绝原因是否原样传递。此外还检查自动和显式状态、属性合并、事件顺序、片段结束后忽略记录调用、嵌套与并发时的父子关系以及链接。

测试夹具提供 `propagation` 后，还会验证 JSON 往返、多个适配器之间的连续传递，以及载体缺失或未知时回退到根上下文的行为。提供 `metrics` 和 `getMetrics()` 后还会检查测量顺序、直方图样例和输入复制。套件不测试格式错误的输入，也不要求吞掉适配器或后端异常。`getSpans()` 可以先刷新异步导出器再返回。测试子路径依赖 Node 的断言 API，遥测包根入口仍能在不同运行时中使用。

## 带类型约束的模式

为保持适配器的通用性，底层片段 API 允许任意名称和属性集合。业务包可以声明字段范围明确、可序列化的模式，并从中推断精确的 TypeScript 类型。

```typescript
import {
  createTypedSpanStarter,
  defineTelemetrySchema,
} from '@earendil-works/pi-telemetry';

export const EXAMPLE_TELEMETRY_SCHEMA = defineTelemetrySchema({
  version: 1,
  spans: {
    'example.read': {
      description: '读取一个资源',
      parents: { kind: 'any' },
      startAttributes: {
        'example.resource': {
          type: 'string',
          required: true,
          values: ['account', 'project'],
          description: '资源类型',
        },
      },
      endAttributes: {
        'example.item_count': {
          type: 'number',
          description: '返回的条目数',
        },
      },
      events: {
        'example.cache': {
          description: '缓存查找结果',
          attributes: {
            'example.cache.hit': {
              type: 'boolean',
              required: true,
              description: '缓存中是否存在该资源',
            },
          },
        },
      },
      status: {
        default: 'ok',
        errorWhen: '读取时抛出异常或返回错误结果',
      },
    },
  },
} as const);

const startSpan = createTypedSpanStarter(
  telemetryContext,
  [EXAMPLE_TELEMETRY_SCHEMA],
);
```

启动函数为每个片段名提供一个重载，在编译期检查名称与属性。如果名称是联合类型，需要先收窄类型再调用，以便保持名称与其属性模式的对应关系。回调还会收到启动子片段的函数，该函数使用相同的模式，并已绑定到当前回调的片段。

```typescript
await startSpan(
  'example.read',
  { 'example.resource': 'account' },
  async (span, startChildSpan) => {
    span.addEvent('example.cache', { 'example.cache.hit': true });
    const accounts = await readAccounts();
    span.setAttributes({ 'example.item_count': accounts.length });

    await startChildSpan(
      'example.read',
      { 'example.resource': 'project' },
      async (childSpan) => {
        const projects = await readProjects();
        childSpan.setAttributes({ 'example.item_count': projects.length });
      },
    );

    return accounts;
  },
);
```

### 开始属性与结束属性

`startAttributes` 和 `endAttributes` 描述通常何时能取得属性值，运行时两者使用同一份存储。

| 模式字段 | 如何记录 | 是否必填 |
|---|---|---|
| `startAttributes` | 创建片段时通过带类型约束的启动函数的 `attributes` 参数传入 | 每个定义都显式指定 `required: true` 或 `false` |
| `endAttributes` | 在回调中通过受模式约束的片段方法 `setAttributes()` 添加 | 始终可选 |

两组属性最终都成为同一个后端片段的普通属性，没有独立的结束属性负载或结束回调。在前面的示例中，`example.read` 开始时就知道 `example.resource` 的值，`example.item_count` 则要等 `readAccounts()` 返回后才能确定。

```typescript
await startSpan(
  'example.read',
  { 'example.resource': 'account' }, // 必填的开始属性
  async (span) => {
    const accounts = await readAccounts();
    span.setAttributes({
      'example.item_count': accounts.length, // 可选的结束属性
    });
    return accounts;
  },
); // 回调完成时片段结束
```

“结束”表示在执行过程中补充结果。只要回调仍在运行，随时都可以设置结束属性。无法取得值时可以省略，完全不调用 `setAttributes()` 也有效。这样能处理提前失败、取消以及仅在某些路径上才有的提供商专属数据。

多次调用 `setAttributes()` 会合并到同一属性集合中。对于同一个键，新写入的已定义值覆盖旧值，`undefined` 会被忽略。受模式约束的方法只接受当前片段已声明的结束属性。

设置属性不会结束片段。当回调返回普通值、返回的 Promise 兑现或被拒绝、或回调抛出异常时，`startSpan()` 才实际结束片段。结束后调用记录方法不再生效。

同一个启动函数还可以组合多个独立维护版本的模式。以下示例将应用自己声明的模式和 Pi 的 AI 请求模式组合使用。

```typescript
import { AI_TELEMETRY_SCHEMA } from '@earendil-works/pi-ai/models';

const startAgentSpan = createTypedSpanStarter(
  telemetryContext,
  [EXAMPLE_TELEMETRY_SCHEMA, AI_TELEMETRY_SCHEMA],
);
```

内联模式数组会自动保留元组类型，单独声明的数组应添加 `as const`。如果数组内出现重复的片段名称字面量，编译期会报错。启动函数在运行时不会合并、检查或保留模式。

从模式推断出的类型会拒绝缺少必填属性、含有未知键、值超出允许集合、使用未声明事件以及向空模式传入属性的情况。结束属性始终可选，类型系统不强制调用 `setAttributes()`。

`defineTelemetrySchema()` 是保留精确类型的恒等函数，返回可序列化为 JSON 的普通数据。运行时不验证模式，也不强制执行父片段规则。

## 模式元数据

支持以下属性类型。

- 标量类型 `string`、`number` 和 `boolean`。
- 数组类型 `string[]`、`number[]` 和 `boolean[]`。

属性定义可使用以下字段。

- `values` 限定标量的可选值。
- `elementValues` 限定数组元素的可选值。
- `examples` 提供文档示例。
- `sensitive` 标记需要特殊处理的数据。
- `cardinality` 标注预期基数为低（`low`）或高（`high`）。

开始属性和事件属性需要声明 `required`，结束属性无需该字段，详见[开始属性与结束属性](#开始属性与结束属性)。

父片段元数据用于描述允许的层级关系。

- `{ kind: 'any' }` 允许作为根片段，或以任意调用方片段为父级。
- `{ kind: 'root_or_external' }` 允许作为根片段，或以模式以外的调用方片段为父级。
- `{ kind: 'spans', spans: [...] }` 仅允许列出的模式片段作为父级。

适配器无需理解模式对象。埋点辅助函数和测试使用这些模式，确保实际记录的名称与属性一致。

## 接入 Pi 各包

当前工作区的职责分配如下。

- `@earendil-works/pi-telemetry` 提供不依赖特定遥测后端的接口、空操作上下文和内存参考实现、模式工具以及适配器一致性测试。
- `@earendil-works/pi-ai` 通过提供商请求选项中的 `telemetry` 字段接收父 `TelemetrySpan`，并从根入口和 `./models` 入口导出 `AI_TELEMETRY_SCHEMA`。
- 本分支的 `@earendil-works/pi-agent-core` 没有导出专用的智能体遥测模式。应用可按上面的示例定义自己的模式。

```typescript
import { AI_TELEMETRY_SCHEMA } from '@earendil-works/pi-ai/models';
```

AI 模式使用 `pi.ai.*` 名称。适配器可将其映射为符合后端约定的名称，无需改动 Pi 记录的原始名称。

## 安全与可移植性

遥测仅供诊断。不要把 `TelemetryContext`、`TelemetrySpan` 或后端原生追踪对象持久化到记录、消息、快照或延迟处理句柄中。注入得到的 `TelemetryCarrier` 可跨传输边界传递，也可以作为可选的诊断关联数据保存。更换适配器可能导致关联丢失，业务状态不能依赖这些载体。

属性值仅限基本类型的标量和数组。除非模式和数据策略明确允许，否则业务埋点应避免记录提示词、模型回复、工具参数或输出、文件内容、提供商请求或响应正文、请求头、凭据及自由文本形式的错误详情。

本包不使用 `AsyncLocalStorage` 等特定运行时的隐式上下文 API，可用于 Node.js、Bun、浏览器及工作线程。后端适配器需自行确保与目标运行时兼容。

## API 参考

### 核心类型与常量

| 导出项 | 用途 |
|---|---|
| `TelemetryContext` | 启动由回调管理的子片段，可选提供指标与传播能力 |
| `TelemetrySpan` | 记录属性、事件和状态，也可作为子片段的父上下文 |
| `SpanOptions` | 片段名称、可选的开始属性和链接 |
| `SpanLink` | 链接的目标上下文与可选属性 |
| `TelemetryCarrier` | 可通过 JSON 安全传输的不透明字符串映射 |
| `TelemetryPropagation` | 适配器可选的上下文注入与提取能力 |
| `NOOP_TELEMETRY_PROPAGATION` | 禁用遥测时共享的空操作传播实现 |
| `TelemetryMetrics` | 适配器可选的指标工具工厂 |
| `TelemetryCounter` / `TelemetryUpDownCounter` | 提供 `add()` 方法的指标工具 |
| `TelemetryHistogram` | 提供 `record()` 方法并接受可选样例上下文的指标工具 |
| `InstrumentOptions` / `HistogramOptions` | 描述、单位及直方图分桶边界建议 |
| `NOOP_TELEMETRY_METRICS` | 共享的空操作指标工具 |
| `RecordedTelemetryMeasurement` | 捕获的测量值和可选样例 |
| `SpanAttributes` / `AttributeValue` | 适配器层开放的属性集合及支持的值类型 |
| `SpanStatus` | 显式的 `ok` 或 `error` 状态 |
| `NOOP_TELEMETRY_CONTEXT` | 禁用遥测时共享的空操作上下文 |
| `InMemoryTelemetryContext` | 在进程内按确定顺序记录的参考适配器 |
| `RecordedTelemetrySpan` | 标准化的追踪片段快照 |
| `RecordedTelemetryEvent` | 标准化的事件快照 |
| `RecordedTelemetryLink` | 记录的目标载体及链接属性 |
| `TelemetryStore` | 查找和读取已结束的调用链记录，查询指标 |
| `StoredSpan` / `StoredTrace` | 独立于后端、带有时间信息的追踪片段与调用链快照 |
| `TraceQuery` / `MetricQuery` | 筛选调用链、分页及筛选指标 |
| `StoredMetric` | 包含计数、总和、最小值和最大值的指标区间记录 |

### 模式定义与类型推断

| 导出项 | 用途 |
|---|---|
| `defineTelemetrySchema()` | 保留可序列化模式数据类型的恒等函数 |
| `createTypedSpanStarter()` | 将父上下文绑定到一个或多个模式的片段定义 |
| `createTypedMetrics()` / `TypedTelemetryMetrics` | 将指标名称、种类、元数据和属性绑定到模式 |
| `TelemetryMetricDefinition` / `TelemetryMetricAttributeDefinition` | 可序列化的指标元数据和低基数属性定义 |
| `SchemaTelemetryCounter` / `SchemaTelemetryHistogram` | 受模式约束的记录方法 |
| `TypedSpanStarter` | 精确的启动函数类型，递归地将回调中的子片段启动函数绑定到当前片段 |
| `TelemetrySchemaDefinition` | 顶层模式结构 |
| `TelemetrySpanDefinition` | 片段的元数据、父级、属性、事件及状态规则 |
| `TelemetryAttributeType` | 支持的标量和数组类型名称 |
| `TelemetryAttributeMetadata` | 描述、敏感性及基数元数据 |
| `TelemetryAttributeDefinition` | 属性类型、允许值、示例及元数据 |
| `TelemetryStartAttributeDefinition` | 含必填标志的开始属性定义 |
| `TelemetryEventAttributeDefinition` | 含必填标志的事件属性定义 |
| `TelemetryEventDefinition` | 事件描述与属性定义 |
| `TelemetryParentDefinition` | 允许任意父级、仅限根或外部父级、或限定在指定片段范围内的父级规则 |
| `TelemetrySchemaSpanName` | 已声明片段名称的联合类型 |
| `TelemetrySchemaSpanStartAttributes` | 推断单个片段精确的开始属性 |
| `TelemetrySchemaSpanEndAttributes` | 推断单个片段可选的结束属性 |
| `TelemetrySchemaSpanEventName` | 单个片段所声明事件名称的联合类型 |
| `TelemetrySchemaSpanEventAttributes` | 推断单个事件精确的属性 |
| `SchemaTelemetrySpan` | 限于单个模式片段的视图 |
| `TelemetrySchemaSpanUnion` | 模式中所有片段的可辨识联合类型 |
| `InferStartAttributes` | 从开始属性定义推断必填值和可选值 |
| `InferOptionalAttributes` | 从结束属性定义推断可选值 |
| `InferEventAttributes` | 从事件属性定义推断必填值和可选值 |
| `InferRequiredAndOptionalAttributes` | 对含必填标志的定义进行类型推断的共用工具 |
| `ExactTelemetryAttributes` | 拒绝预期属性集合之外的键 |

### 测试子路径

| 导出项 | 用途 |
|---|---|
| `createTelemetryAdapterConformance()` | 生成与测试运行器无关的适配器一致性用例 |
| `TelemetryAdapterFixture` | 单个用例独享的新上下文和标准化快照读取器 |
| `TelemetryAdapterFixtureFactory` | 创建彼此隔离的测试夹具 |
| `TelemetryAdapterConformanceCase` | 由测试运行器执行的分组用例 |

## 开发

环境配置和检查步骤见[工作区指南](../../CONTRIBUTING.md)。

## 许可证

MIT
