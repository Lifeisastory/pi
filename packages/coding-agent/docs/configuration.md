# 配置

CLI 默认从 `~/.pi/agent` 读取配置文件。设置 `PI_CODING_AGENT_DIR` 可切换目录。CLI 仅读取全局设置，项目指令单独加载。

| 文件 | 用途 |
| --- | --- |
| `settings.json` | 模型选择、自定义提示词、工具和请求选项 |
| [`models.json`](models-configuration.md) | 兼容端点和模型覆盖配置 |
| `auth.json` | 通过 `pi auth login` 保存的 API 密钥 |
| [`sessions/`](sessions.md) | 按工作目录分组的会话历史 |

## settings.json 示例

```json
{
  "defaultProvider": "deepseek",
  "defaultModel": "deepseek-flash",
  "customPrompt": "先查看项目现有规范，修改后运行相关测试。",
  "images": { "autoResize": true, "blockImages": false },
  "compaction": { "enabled": true }
}
```

用 `pi --list-models` 查看当前凭据可用的模型。显式指定的 `--model provider/id` 优先于会话中保存的模型和全局默认值。原模型不可用时，可用 `--model` 选择其他模型。

思考级别依次取自模型参数中显式指定的级别、会话中保存的级别、`modelThinkingLevels["provider/id"]` 和 `defaultThinkingLevel`。在[交互终端](terminal.md)中，`/model` 和 `/thinking` 只修改当前会话，默认配置保持不变。可用级别取决于模型。令牌预算见[自动压缩](compaction.md)。

## 项目指令

Pi 先读取智能体目录中的指令，再从上级目录逐层读取到工作目录。每个目录按以下顺序选取第一个可用的文件。

1. `AGENTS.override.md`
2. `AGENTS.md` 或 `AGENTS.MD`
3. `CLAUDE.md` 或 `CLAUDE.MD`

自定义提示词替换默认的开场说明，工具使用规则和项目指令仍然生效。恢复会话时会重新加载这些指令。首次使用其他项目时请先审阅指令。

## 工具与存储

Windows 默认使用 PowerShell，其他平台默认使用 Bash。可通过 `--shell bash` 或 `--shell powershell` 选择。`shellPath` 和 `shellCommandPrefix` 用于配置 Bash。CLI 会把 `retry.provider` 选项传给模型运行时。

设置 `PI_CODING_AGENT_SESSION_DIR` 可更改会话存储位置。`PI_OFFLINE=1` 禁止下载工具，仍允许请求模型提供商。[源码启动脚本](../../../README.md#从源码启动)还支持 `--no-env`。
