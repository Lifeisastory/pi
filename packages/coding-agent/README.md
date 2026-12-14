# Pi 代码智能体

`pi` 在当前工作目录中启动编程会话。它会读取项目指令，用 `grep`、`find` 和 `ls` 搜索文件，用 `read`、`write` 和 `edit` 读写代码。默认在 Windows 上使用 PowerShell，在其他系统上使用 Bash。Shell 以当前用户的权限运行，请选择可信的工作目录。

有关配置、会话存储和智能体循环的说明，请参阅[文档索引](docs/index.md)。

## CLI

从源码运行时，在仓库根目录用 `./pi-test.sh` 或 `.\pi-test.ps1` 替换示例中的 `pi`。

```sh
pi
pi --plain
pi auth --help
pi --list-models
pi --model provider/id -p "说明测试是如何组织的"
pi --continue
pi --no-session --shell bash
```

请将 `provider/id` 换成可用模型的完整标识。用户设置和凭据存放在 `~/.pi/agent`，也可通过 `PI_CODING_AGENT_DIR` 指定目录。CLI 会读取全局设置和项目指令，忽略项目级设置。

在终端中启动时，如果没有传入提示词，Pi 会打开[交互编辑器](docs/terminal.md)。输入 `/help` 查看命令，使用 `@路径` 引用文件，通过 `/model` 切换模型，通过 `/diff` 查看本地改动。任务进行中可以提交补充指令，按 Ctrl+C 中断，输入 `/exit` 退出。

使用 `--plain` 可逐行输入指令。管道输入会按行依次执行。在纯文本模式和单次请求中，回复写入标准输出，工具进度写入标准错误。文件引用和命令菜单仅在交互编辑器中生效，逐行模式也支持 `/exit`。

用 `--session file.jsonl` 打开或创建指定会话，并在原工作目录中恢复。[会话恢复](docs/sessions.md)兼容 P4 和 P5 生成的线性 v3 历史，拒绝包含分支的文件。

CLI 会加载 `AGENTS.md`，还可从全局 `settings.json` 读取 `customPrompt`。当前版本不加载 Skills。[自动压缩](docs/compaction.md)会额外调用模型总结早期消息。可在同一个配置文件中设置 `"compaction": { "enabled": false }` 关闭自动压缩。

## 模型与 API 密钥

运行 `pi auth login deepseek`、`pi auth login openai` 或 `pi auth login anthropic`，按提示输入 API 密钥。CLI 将密钥保存到 `auth.json`。也可以设置环境变量 `DEEPSEEK_API_KEY`、`OPENAI_API_KEY` 或 `ANTHROPIC_API_KEY`。用 `pi auth check --provider deepseek --json` 可以检查本地配置，此命令不会访问远程服务。`pi auth logout deepseek` 删除已保存的密钥。旧版 OAuth 凭据会被忽略。

运行时使用内置模型目录和本地配置，不会获取远程目录或读取旧目录缓存。如需接入兼容端点，请编辑智能体目录下的 `models.json`。下例将内置 OpenAI 模型的协议从 Responses 切换到 Chat Completions，并添加一个自定义 DeepSeek 模型 ID。请先将示例主机替换成可信端点。

```json
{
  "providers": {
    "openai": {
      "baseUrl": "https://example.test/v1",
      "api": "openai-completions",
      "apiKey": "$PROXY_API_KEY"
    },
    "deepseek": {
      "baseUrl": "https://api.deepseek.com",
      "api": "openai-completions",
      "apiKey": "$DEEPSEEK_API_KEY",
      "models": [{ "id": "deepseek-v4-flash" }]
    }
  }
}
```

| API | 基础地址示例 | 请求路径 |
| --- | --- | --- |
| `openai-completions` | `https://example.test/v1` | `/v1/chat/completions` |
| `openai-responses` | `https://example.test/v1` | `/v1/responses` |
| `anthropic-messages` | `https://example.test` | `/v1/messages` |

Anthropic SDK 会在基础地址后拼接 `/v1/messages`。各模型可配置的字段见[配置模式](schemas/models.schema.json)。

## SDK

包的主入口导出 `createCodingAgent`、`CodingSession`、`SessionManager`、`ModelRuntime`、`AuthStorage`、工具和压缩相关函数。按需导入时可使用 `./coding-session` 和 `./tools`。

```ts
import { createCodingAgent, ModelRuntime, SessionManager } from "@earendil-works/pi-coding-agent";

const runtime = await ModelRuntime.create();
try {
    const [model] = await runtime.getAvailable();
    if (!model) throw new Error("请先配置模型提供商");
    const session = createCodingAgent({
        model,
        sessionManager: SessionManager.inMemory(process.cwd()),
        streamFn: (model, context, options) => runtime.streamSimple(model, context, options),
    });
    try {
        await session.prompt("介绍这个项目");
        console.log(session.agent.state.messages.at(-1));
    } finally {
        await session.dispose();
    }
} finally {
    await runtime.dispose();
}
```

使用 `session.agent.subscribe` 订阅事件，通过 `loop` 选项提供 Agent 钩子。向 `createCodingAgent` 传入 `customPrompt` 和 `compaction` 可配置会话。`prepareRequest` 钩子接收自动压缩后的上下文。轻量终端基于这套 SDK 实现。旧版 `AgentSession` SDK、扩展宿主、RPC、MCP 和 CodeMode 接口已移除。

## 许可证

MIT
