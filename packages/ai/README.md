# Pi AI

本包为代码智能体提供流式对话、工具调用、请求取消、重试和 token 用量统计。内置目录只收录对话模型。模型声明支持图片输入时，也可以接收图片。

| 提供商 | 默认 API | 密钥环境变量 |
| --- | --- | --- |
| DeepSeek | `openai-completions` | `DEEPSEEK_API_KEY` |
| OpenAI | `openai-responses` | `OPENAI_API_KEY` |
| Anthropic | `anthropic-messages` | `ANTHROPIC_API_KEY` |

## SDK

用 `builtinModels()` 创建已注册全部内置提供商的模型集合。请求前先设置对应的密钥环境变量。下面的示例逐段输出文本，最后检查完整响应的停止原因。

```ts
import { builtinModels, getBuiltinModel } from "@earendil-works/pi-ai/providers/all";

const models = builtinModels();
const model = getBuiltinModel("openai", "gpt-4o");
const stream = models.streamSimple(model, {
    messages: [{ role: "user", content: "解释 TypeScript 中的类型守卫。", timestamp: Date.now() }],
});
for await (const event of stream) {
    if (event.type === "text_delta") process.stdout.write(event.delta);
}
const result = await stream.result();
if (result.stopReason === "error") throw new Error(result.errorMessage);
```

包的根入口导出 `createModels`、`createProvider` 和 `fauxProvider`，可用来配置自定义提供商和离线模拟会话。`/models` 入口不加载内置目录，`/compat` 入口会注册上述三种对话 API，供全局派发使用。

重新生成模型元数据的步骤见[模型目录指南](catalog/README.md)。配置 `models.json` 和使用 API 密钥登录的方法见[代码智能体指南](../coding-agent/docs/models-configuration.md)。

本分支已移除 OAuth、订阅账户登录、图片生成、分类器和独立的 `pi-ai` 可执行程序。
