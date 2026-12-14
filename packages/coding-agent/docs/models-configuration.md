# 模型与 API 密钥

Pi 加载内置对话模型和[智能体目录](configuration.md)中的本地 `models.json`。CLI 使用 API 密钥认证。登录、退出和本地凭据检查见[认证命令](../README.md#模型与-api-密钥)。

## 添加兼容端点

请选择可信端点，把密钥存入 `apiKey` 指定的环境变量，并将示例地址和模型 ID 替换为端点支持的值。

```json
{
  "providers": {
    "office": {
      "baseUrl": "https://example.test/v1",
      "api": "openai-completions",
      "apiKey": "$OFFICE_API_KEY",
      "models": [
        { "id": "code-model", "contextWindow": 32768, "maxTokens": 4096 }
      ]
    }
  }
}
```

使用 `pi --list-models --provider office` 检查模型列表，用 `pi --model office/code-model` 启动会话。列出模型时只检查本地配置，不验证端点连通性。

| API | 基础地址示例 | 请求路径 |
| --- | --- | --- |
| `openai-completions` | `https://example.test/v1` | `/v1/chat/completions` |
| `openai-responses` | `https://example.test/v1` | `/v1/responses` |
| `anthropic-messages` | `https://example.test` | `/v1/messages` |

## 修改内置模型

使用已有的提供商 ID 可覆盖内置配置。提供商级别的 `api` 和 `baseUrl` 会影响继承该配置的模型。通过 `modelOverrides` 修改现有模型的字段，通过 `models` 声明新模型 ID。请准确设置上下文窗口，确保[上下文压缩](compaction.md)正常工作。

支持的字段见 [JSON Schema](../schemas/models.schema.json)。修改模型配置模式后，在仓库根目录执行 `npm run generate:schemas --workspace packages/coding-agent` 重新生成文件。内置模型的生成方式见[模型目录指南](../../ai/catalog/README.md)。
