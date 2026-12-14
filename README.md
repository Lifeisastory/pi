# Pi 代码智能体

这是 [Pi](https://github.com/earendil-works/pi) 的一个分支，用于在本地项目中阅读、修改和验证代码。你可以在[交互终端](packages/coding-agent/docs/terminal.md)中连续对话，也可以用纯文本模式、管道或单次命令执行任务。长对话支持自动压缩和 JSONL 会话恢复。

智能体会以当前用户的权限执行命令和写入文件。请使用可信的项目目录，或在隔离环境中运行。

## 从源码启动

需要 Node.js 22.19 或更高版本。在仓库根目录安装依赖，从 models.dev 和本地模型目录加载数据，然后检查命令行入口。

```sh
npm ci --ignore-scripts
npm run hydrate:model-data
npm run check:model-data
npm run --silent local --workspace packages/coding-agent -- --help
```

[配置 API 密钥](packages/coding-agent/README.md#模型与-api-密钥)后，在 Windows PowerShell 中运行 `.\pi-test.ps1`，在其他系统中运行 `./pi-test.sh`。输入 `/help` 查看命令，输入 `@README.md` 引用文件，输入 `/diff` 查看本地改动。加上 `--plain` 可切换到逐行模式。更多示例见 [CLI 与 SDK 指南](packages/coding-agent/README.md)。

启动脚本以当前工作目录为项目目录。在其他项目中也可以用绝对路径调用脚本。`--no-env` 会忽略环境变量中三个内置提供商的 API 密钥，但 Pi 仍可读取 `auth.json` 和 `models.json`。要隔离配置，请将 `PI_CODING_AGENT_DIR` 指向空目录。

离线测试工具时，请将 `rg`（ripgrep）和 `fd` 加入 `PATH`。在 Windows 上测试 Bash 还需要 Git Bash。`PI_OFFLINE=1` 会禁止自动下载工具，模型请求仍可联网。

## 完成一次代码任务

1. [设置默认模型和项目指令](packages/coding-agent/docs/configuration.md)。
2. 运行 `./pi-test.sh -p "查找编辑工具的测试"`。Windows 用户将脚本名换成 `.\pi-test.ps1`。实际请求会使用已配置的模型，可能产生费用。
3. 使用 `--continue` [恢复会话](packages/coding-agent/docs/sessions.md)。长任务会触发[自动压缩](packages/coding-agent/docs/compaction.md)。
4. 如需定制循环，先了解[请求与工具调用的生命周期](packages/coding-agent/docs/how-pi-works.md)和 [Agent 钩子](packages/agent/README.md#请求准备与轮次收尾)。

## 源码结构

| 工作区 | 职责 |
| --- | --- |
| [coding-agent](packages/coding-agent) | 交互终端、纯文本 CLI、本地工具、项目指令、线性会话和上下文压缩 |
| [agent](packages/agent) | 模型与工具调用循环、事件流、取消和钩子 |
| [ai](packages/ai) | 模型、提供商、认证与流式响应 |
| [schema](packages/schema) | 构造和验证数据模式 |
| [telemetry](packages/telemetry) | 调用链追踪接口 |

本分支的五个 npm 工作区均为私有包。依赖检查、定向测试与源码验证见[开发指南](CONTRIBUTING.md)。迁移进度和离线回归范围见[重构记录](_DOCS/REFACTOR-PLAN.md)。

## 许可证

[MIT](LICENSE)
