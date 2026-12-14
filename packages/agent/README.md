# @earendil-works/pi-agent-core

本包基于 `@earendil-works/pi-ai` 实现有状态的智能体，支持工具调用和事件流。

## 安装

使用本分支时，请先按[工作区设置说明](../../README.md#从源码启动)安装依赖。

## 快速开始

```typescript
import { Agent } from "@earendil-works/pi-agent-core";
import { createModels } from "@earendil-works/pi-ai";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";

const models = createModels();
models.setProvider(anthropicProvider());
const model = models.getModel("anthropic", "claude-sonnet-4-6");
if (!model) throw new Error("找不到模型");

const agent = new Agent({
  initialState: {
    systemPrompt: "你是一名乐于助人的助手。",
    model,
  },
  streamFn: models.streamSimple.bind(models),
});

agent.subscribe((event) => {
  if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") {
    // 逐块输出新增文本
    process.stdout.write(event.assistantMessageEvent.delta);
  }
});

await agent.prompt("你好");
```

## 核心概念

### 智能体消息与模型消息

智能体内部使用 `AgentMessage` 表示消息，支持以下类型。

- 标准消息，如 `system`、`user`、`assistant` 和 `toolResult`。
- 通过 TypeScript 声明合并添加的应用自定义消息。

每次请求大语言模型（LLM）前，`convertToLlm` 都会过滤或转换自定义消息，生成提供商可以处理的消息序列。

### 消息流转

```
AgentMessage[] → transformContext() → AgentMessage[] → convertToLlm() → Message[] → LLM
                    （可选）                           （必需）
```

1. **transformContext** 可裁剪旧消息、注入外部上下文。
2. **convertToLlm** 过滤仅用于界面的消息，将自定义类型转换为模型支持的格式。

## 事件流

智能体通过事件通知界面更新。了解事件顺序有助于正确显示运行进度。

### prompt() 的事件顺序

调用 `prompt("你好")` 时，典型事件序列如下。

```
prompt("你好")
├─ agent_start
├─ turn_start
├─ message_start   { message: userMessage }      // 用户输入
├─ message_end     { message: userMessage }
├─ message_start   { message: assistantMessage } // 模型开始回复
├─ message_update  { message: partial... }       // 流式增量
├─ message_update  { message: partial... }
├─ message_end     { message: assistantMessage } // 完整回复
├─ turn_end        { message, toolResults: [] }
└─ agent_end       { messages: [...] }
```

### 包含工具调用的轮次

如果助手调用了工具，循环通常会继续请求模型。

```
prompt("读取 config.json")
├─ agent_start
├─ turn_start
├─ message_start/end  { userMessage }
├─ message_start      { 包含 toolCall 的助手消息 }
├─ message_update...
├─ message_end        { assistantMessage }
├─ tool_execution_start  { toolCallId, toolName, args }
├─ tool_execution_update { partialResult }           // 工具支持流式输出时发出
├─ tool_execution_end    { toolCallId, result }
├─ message_start/end  { toolResultMessage }
├─ turn_end           { message, toolResults: [toolResult] }
│
├─ turn_start                                        // 下一轮
├─ message_start      { assistantMessage }           // 模型根据工具结果回复
├─ message_update...
├─ message_end
├─ turn_end
└─ agent_end
```

工具有两种执行模式。

- `parallel`（默认）按调用顺序逐项预检，并发执行获准的工具。每项结果确定后立即发出 `tool_execution_end`，最后按助手消息中的调用顺序生成 `toolResult` 消息和 `turn_end.toolResults`。
- `sequential` 沿用逐项执行方式，每项调用完成后才处理下一项。

并发时，工具完成事件按实际完成顺序发出，持久化的工具结果仍与调用顺序一致。

全局模式通过智能体配置中的 `toolExecution` 指定，也可以在 `AgentTool` 上设置 `executionMode`。如果一批调用中任一工具指定了 `executionMode: "sequential"`，整批都串行执行，即使全局允许并发。

发出 `tool_execution_start` 并完成参数解析和校验后，循环调用 `beforeToolCall`。它可以阻止工具执行，也可以在拦截结果中设置 `terminate: true`。工具执行完毕后，循环先调用 `afterToolCall`，再发出 `tool_execution_end` 和最终结果消息事件。

工具返回值、`beforeToolCall` 的拦截结果以及 `afterToolCall` 的覆盖结果都可以用 `terminate: true` 建议跳过自动追问。只有本批次所有最终结果均设置该标记，才会跳过工具触发的下一次模型请求。混合批次照常继续。

使用 `Agent` 类时，循环会等待助手消息的 `message_end` 处理完毕，再开始工具预检。因此 `beforeToolCall` 看到的智能体状态已包含发起调用的助手消息。

### 请求准备与轮次收尾

在每次对话请求前都会调用 `prepareRequest`，首次请求也不例外。此时待处理输入的事件已发出，可以用持久化会话中的最新上下文替换当前上下文。

```typescript
agent.prepareRequest = async ({ context }) => ({
  context: { ...context, messages: await session.loadModelContext() },
});
```

`prepareRequest` 不读取消息队列。执行期间收到的补充指令将在下次正常检查队列时处理。

助手消息和所有工具结果确定后、发出 `turn_end` 之前，循环调用 `finishTurn`。正常、出错和中止的回复都会经过该钩子。

```typescript
agent.finishTurn = async ({ message }) => {
  if (message.stopReason === "error" || message.stopReason === "aborted") return;
  if (shouldEndRun(message)) return { action: "end" };
  return needsAnotherResponse(message) ? { action: "continue" } : undefined;
};
```

- 返回 `undefined` 时，沿用默认调度逻辑。
- 返回 `{ action: "end" }` 时，发出 `turn_end` 后立即停止，不再检查补充指令或后续任务队列，也不再准备请求。
- 对正常回复返回 `{ action: "continue" }` 时，保证再请求一次模型。若工具结果、补充指令或后续任务已经触发请求，就不重复请求。否则只用现有上下文发起一次请求。

出错或中止时循环一定退出，此时忽略钩子的返回值。下次请求结束后仍会调用 `finishTurn`，因此无条件返回 `{ action: "continue" }` 会导致无限循环。

从已移除的 `shouldStopAfterTurn` 迁移时，使用 `{ action: "end" }` 表示停止。旧钩子只在正常回复时运行。若判断函数有副作用或依赖成功响应，请先跳过错误和中止情况。

```typescript
finishTurn: async (turn, signal) => {
  if (turn.message.stopReason === "error" || turn.message.stopReason === "aborted") return;
  return (await shouldStop(turn, signal)) ? { action: "end" } : undefined;
},
```

每轮请求的生命周期如下。

```text
本轮选中的输入事件
→ prepareRequest
→ 提供商响应
→ 工具结果
→ finishTurn
→ turn_end
→ 按调度逻辑继续或发出 agent_end
```

### continue() 与队列输入

`continue()` 会拒绝空对话和仅有系统消息的对话，并保留队列。若最后一条消息来自用户或工具，循环基于现有上下文继续，启动时先检查补充指令，后续任务等到当前回复自然结束后再处理。

```typescript
agent.followUp({ role: "user", content: "重试完成后继续处理", timestamp: Date.now() });
await agent.continue(); // 首次请求重试已有的 user 或 toolResult 消息。
```

如果末条消息来自助手，`continue()` 不能直接发起请求。它会先尝试取一批补充指令，取不到时再尝试取一批后续任务。每批取一条还是取全部，由相应的队列模式决定。

```typescript
agent.steer({ role: "user", content: "从这里继续", timestamp: Date.now() });
await agent.continue(); // 末条消息来自助手，因此这里使用队列中的消息。
```

### 事件类型

| 事件 | 说明 |
| --- | --- |
| `agent_start` | 智能体开始处理任务 |
| `agent_end` | 本次运行的最后一个事件，仍需等待订阅者处理完毕 |
| `turn_start` | 新一轮开始，包含一次模型请求及其触发的工具调用 |
| `turn_end` | 本轮结束，附带助手消息和工具结果 |
| `message_start` | 开始处理一条消息 |
| `message_update` | 仅用于助手消息，`assistantMessageEvent` 携带增量内容 |
| `message_end` | 消息处理完毕 |
| `tool_execution_start` | 开始处理工具调用 |
| `tool_execution_update` | 工具返回进度 |
| `tool_execution_end` | 工具调用结束 |

`Agent.subscribe()` 注册的监听器按注册顺序逐一执行并等待完成。发出 `agent_end` 后循环不再发送事件，但 `await agent.waitForIdle()` 和 `await agent.prompt(...)` 仍需等待该事件的异步监听器执行完毕才会返回。

## 智能体选项

```typescript
const agent = new Agent({
  // 初始状态。若 messages 尚未以系统消息开头，
  // 则用 systemPrompt 和 tools 构造首条系统消息。
  initialState: {
    systemPrompt: string,
    model: Model<any>,
    thinkingLevel: "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max",
    tools: AgentTool<any>[],
    messages: AgentMessage[],
  },

  // 将 AgentMessage[] 转换成模型的 Message[]，使用自定义消息时必须提供。
  convertToLlm: (messages) => messages.filter(...),

  // 在 convertToLlm 前变换上下文，例如裁剪或压缩。
  transformContext: async (messages, signal) => pruneOldMessages(messages),

  // 补充指令每次取一条（默认）或全部取出（"all"）。
  steeringMode: "one-at-a-time",

  // 后续任务每次取一条（默认）或全部取出（"all"）。
  followUpMode: "one-at-a-time",

  // 必须提供流式请求函数。它接收 TranscriptContext，
  // 提示词和工具位于历史中的系统消息内，不直接挂在上下文上。
  streamFn: models.streamSimple.bind(models),

  // 提供商用于缓存的会话 ID。
  sessionId: "session-123",

  // 向提供商标识应用的 pi-ai ClientIdentity，按字段覆盖 DEFAULT_AGENT_IDENTITY。
  // 默认配置为 { attribution: PI_ATTRIBUTION }，请求头中的应用名为 pi。
  // 可以传入自己的应用信息，或设为 null 以省略这些信息。
  identity: { attribution: { name: "my-app", url: "https://my-app.example" } },

  // 可选的 API 密钥解析函数。
  getApiKey: async (provider) => lookupApiKey(provider),

  // 工具执行模式为并发（默认）或串行（"sequential"）。
  toolExecution: "parallel",

  // 参数校验后预检每个调用，可以阻止执行。
  beforeToolCall: async ({ toolCall, args, context }) => {
    if (toolCall.name === "bash") {
      return { block: true, reason: "已禁用 bash", terminate: true };
    }
  },

  // 发出最终工具事件前对每项结果做后处理。
  afterToolCall: async ({ toolCall, result, isError, context }) => {
    if (toolCall.name === "notify_done" && !isError) {
      return { terminate: true };
    }
    if (!isError) {
      return { details: { ...result.details, audited: true } };
    }
  },

  // 每次请求提供商前重建最终上下文。
  prepareRequest: async ({ context }, signal) => {
    return { context: { ...context, messages: await loadCanonicalMessages(signal) } };
  },

  // 在发出 turn_end 前完成本轮收尾。
  // `continue` 保证还有一次请求，已有工具或队列触发的请求也算在内。
  // `end` 在 turn_end 后结束运行，跳过队列检查。
  finishTurn: async ({ message, toolResults }, signal) => {
    return shouldContinue(message, toolResults) ? { action: "continue" } : undefined;
  },

  // 为按令牌分配思考预算的提供商自定义各级别额度。
  thinkingBudgets: {
    minimal: 128,
    low: 512,
    medium: 1024,
    high: 2048,
  },
});
```

## 智能体状态

```typescript
interface AgentState {
  model: Model<any>;
  thinkingLevel: ThinkingLevel;
  tools: AgentTool<any>[];
  messages: AgentMessage[];
  readonly isStreaming: boolean;
  readonly streamingMessage?: AgentMessage;
  readonly pendingToolCalls: ReadonlySet<string>;
  readonly errorMessage?: string;
}
```

通过 `agent.state` 访问状态。

给 `agent.state.tools` 或 `agent.state.messages` 赋值时，智能体会先浅拷贝最外层数组。直接修改读取到的数组会改变当前智能体状态。

对话历史保存系统提示词和工具声明。首条系统消息提供初始提示词，后续系统消息可以增量修改它，具体格式见 pi-ai 的 `SystemMessage`。`agent.state.systemPrompt` 为只读属性，读取时会重放系统消息。

`agent.state.tools` 是当前可执行的工具集。每次请求前，循环将其与历史中声明的工具进行比较，并通过系统消息告知模型有哪些变化。如果已有待处理的系统消息，差异会合并到其中。pi-ai 的 `getCurrentSystemMessage(messages)` 可重建包含工具声明的当前系统消息，也支持包含自定义角色的消息数组。

在对话中途修改提示词时，可以追加系统消息。使用 `content` 补充指令，或用 `sections` 按名称替换指定部分。

```typescript
await agent.prompt([
  { role: "system", content: "", sections: { skills: "<skills>...</skills>" }, timestamp: Date.now() },
  { role: "user", content: "继续", timestamp: Date.now() },
]);
```

流式响应期间，`agent.state.streamingMessage` 保存当前未完成的助手消息。

在整次运行结束前，`agent.state.isStreaming` 一直为 `true`，等待 `agent_end` 订阅者期间也是如此。

## 常用方法

### 发送提示词

```typescript
// 文本提示词
await agent.prompt("你好");

// 附带图片
await agent.prompt("图里有什么？", [
  { type: "image", data: base64Data, mimeType: "image/jpeg" }
]);

// 直接提供 AgentMessage
await agent.prompt({ role: "user", content: "你好", timestamp: Date.now() });

// 从已有输入继续。如果末条消息来自助手，可改用队列中的输入。
await agent.continue();
```

### 管理状态

```typescript
agent.state.model = model;
agent.state.thinkingLevel = "medium";
agent.state.tools = [myTool];
agent.toolExecution = "sequential";
agent.beforeToolCall = async ({ toolCall }) => undefined;
agent.afterToolCall = async ({ toolCall, result }) => undefined;
agent.prepareRequest = async ({ context }) => ({
  context: { ...context, messages: await loadCanonicalMessages() },
});
agent.finishTurn = async () => undefined;
agent.state.messages = newMessages; // 浅拷贝最外层数组
agent.state.messages.push(message);
const nextQueuedMessages = agent.peekQueuedMessages(); // 遵循队列模式，只查看，不取出
agent.reset();
```

### 会话与思考预算

```typescript
agent.sessionId = "session-123";

agent.thinkingBudgets = {
  minimal: 128,
  low: 512,
  medium: 1024,
  high: 2048,
};
```

### 控制运行

```typescript
agent.abort();           // 取消当前操作
await agent.waitForIdle(); // 等待运行结束
```

### 订阅事件

```typescript
const unsubscribe = agent.subscribe(async (event, signal) => {
  if (event.type === "agent_end") {
    // 运行结束前等待会话状态写入完成。
    await flushSessionState(signal);
  }
});
unsubscribe();
```

## 补充指令与后续任务

工具运行期间可以通过 `steer` 提交补充指令，影响下一轮的工作方向。使用 `followUp` 可将新任务排到当前工作自然结束之后。

```typescript
agent.steeringMode = "one-at-a-time";
agent.followUpMode = "one-at-a-time";

// 智能体正在运行工具时提交补充指令。
agent.steer({
  role: "user",
  content: "暂停当前任务，改做这件事。",
  timestamp: Date.now(),
});

// 当前工作结束后再处理这条任务。
agent.followUp({
  role: "user",
  content: "请再总结一下结果。",
  timestamp: Date.now(),
});

const steeringMode = agent.steeringMode;
const followUpMode = agent.followUpMode;

agent.clearSteeringQueue();
agent.clearFollowUpQueue();
agent.clearAllQueues();
```

使用 `clearSteeringQueue`、`clearFollowUpQueue` 或 `clearAllQueues` 丢弃相应队列中的消息。

如果在本轮结束时检测到补充指令，处理顺序如下。

1. 当前助手消息发起的所有工具调用已完成。
2. 循环将补充指令加入上下文。
3. 模型在下一轮作出回应。

只有工具调用和补充指令都不再触发下一轮时，循环才会检查后续任务队列。若有待处理任务，循环会加入相应消息并开始新一轮。

## 自定义消息类型

通过声明合并扩展 `AgentMessage`。

```typescript
declare module "@earendil-works/pi-agent-core" {
  interface CustomAgentMessages {
    notification: { role: "notification"; text: string; timestamp: number };
  }
}

// 现在可以使用这个角色。
const msg: AgentMessage = { role: "notification", text: "通知", timestamp: Date.now() };
```

在 `convertToLlm` 中处理自定义类型。

```typescript
const agent = new Agent({
  streamFn: models.streamSimple.bind(models),
  convertToLlm: (messages) => messages.flatMap(m => {
    if (m.role === "notification") return []; // 过滤仅供界面显示的通知。
    return [m];
  }),
});
```

## 工具

使用 `AgentTool` 定义工具。`parameters` 接受任意 JSON Schema 对象。使用 `@earendil-works/pi-schema` 提供的构造函数时，还能据此推断 `params` 的类型。其他模式通常得到 `unknown`，而 `AgentTool<any>` 对应 `any`。

```typescript
import * as fs from "node:fs/promises";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { obj, str } from "@earendil-works/pi-schema";

const readFileParameters = obj({
  path: str({ description: "文件路径" }),
});

const readFileTool: AgentTool<typeof readFileParameters> = {
  name: "read_file",
  label: "读取文件",  // 界面显示名称
  description: "读取文件内容",
  parameters: readFileParameters,
  // 可选，单独设置这个工具的执行模式。
  // "sequential" 要求整批工具逐个执行。
  // "parallel" 允许与其他工具调用并发执行。
  // 省略时使用全局 toolExecution 配置。
  executionMode: "sequential",
  execute: async (toolCallId, params, signal, onUpdate) => {
    const content = await fs.readFile(params.path, "utf-8");

    // 可选，流式报告进度。
    onUpdate?.({ content: [{ type: "text", text: "正在读取…" }], details: {} });

    // 可选，在这里设置 `terminate: true`。只有本批次所有最终结果
    // 都设置这个标记，才会跳过工具触发的下一次模型请求。
    return {
      content: [{ type: "text", text: content }],
      details: { path: params.path, size: content.length },
    };
  },
};

agent.state.tools = [readFileTool];
```

### 错误处理

工具执行失败时可以**抛出异常**，也可以返回带有 `isError: true` 的结果。如果还要保留 `details` 或 `structuredContent` 供界面和程序读取，请选择后者。仅在 `content` 中描述错误会让调用方误以为执行成功。

```typescript
execute: async (toolCallId, params, signal, onUpdate) => {
  if (!params.path.trim()) {
    throw new Error("文件路径不能为空");
  }
  // 仅在成功时返回内容。
  return { content: [{ type: "text", text: "..." }] };
}
```

智能体会捕获异常，并将其转换成带有 `isError: true` 的工具错误反馈给模型。

可以通过 `execute()`、`beforeToolCall` 的拦截结果或 `afterToolCall` 返回 `terminate: true`，建议在当前批次结束后停止。只有本批次全部最终结果都要求终止时才生效。该标记只影响运行时调度，对话中的 `toolResult` 仍使用标准模型工具结果格式。

## 使用代理

需要通过后端转发请求的浏览器应用可以使用 `streamProxy`。

```typescript
import { Agent, streamProxy } from "@earendil-works/pi-agent-core";

const agent = new Agent({
  streamFn: (model, context, options) =>
    streamProxy(model, context, {
      ...options,
      authToken: "...",
      proxyUrl: "https://your-server.com",
    }),
});
```

## 底层 API

如需直接控制循环，可调用以下底层接口。下面沿用快速开始中的 `models` 和 `model`，分别展示新任务与续跑两种入口。实际调用时按场景选择其中一种。

```typescript
import { type AgentContext, type AgentLoopConfig, type AgentMessage, agentLoop, agentLoopContinue } from "@earendil-works/pi-agent-core";

const context: AgentContext = {
  messages: [{ role: "system", content: "你是一名乐于助人的助手。", timestamp: Date.now() }],
  tools: [],
};

const config: AgentLoopConfig = {
  model,
  convertToLlm: (msgs) => msgs.filter(m => ["system", "user", "assistant", "toolResult"].includes(m.role)),
  toolExecution: "parallel",  // 还要遵循工具自身的 executionMode 设置。
  beforeToolCall: async ({ toolCall, args, context }) => undefined,
  afterToolCall: async ({ toolCall, result, isError, context }) => undefined,
};

const userMessage = { role: "user", content: "你好", timestamp: Date.now() };

const streamFn = models.streamSimple.bind(models);
for await (const event of agentLoop([userMessage], context, config, undefined, streamFn)) {
  console.log(event.type);
}

// 例如从持久化历史中恢复到用户已提问、助手尚未回复的时刻。续跑时无需再次提交输入。
const savedContext = { ...context, messages: [...context.messages, userMessage] };
for await (const event of agentLoopContinue(savedContext, config, undefined, streamFn)) {
  console.log(event.type);
}
```

这些底层事件流用于观察执行过程。事件顺序会保留，但生产端进入后续阶段前不会等待消费端的异步事件处理完成。如果工具预检必须等待消息处理结束，请使用 `Agent` 类提供的订阅机制。

## 许可证

MIT
