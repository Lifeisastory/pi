# 会话管理

默认情况下，Pi 在智能体目录中按工作目录分组存储会话。每个会话有一份按时间排列的 [JSONL 历史记录](session-format.md)。以下命令应在同一项目目录中执行。

```sh
pi --session work.jsonl -p "检查测试套件"
pi --session work.jsonl -p "补充缺失的测试用例"
pi --continue
pi --no-session
```

- `--session` 打开或创建指定文件。自定义文件在默认会话目录以外时，请再次指定路径打开。
- `--continue` 恢复当前目录最近的会话。找不到匹配记录时会新建会话。
- `--no-session` 仅在内存中保留历史。[自动压缩](compaction.md)仍然生效。

在[交互终端](terminal.md)中，`/status` 显示会话路径，`/resume` 列出当前目录的会话，`/resume work.jsonl` 打开已有文件。`/new` 开始一段独立的历史。仅内存模式下，新会话也保留在内存中，无法从磁盘恢复。`/clear` 只清空显示内容。恢复时界面最多显示当前上下文中最近的 80 条消息。

CLI 会恢复保存的模型和思考级别，并重新加载当前项目指令和工具。如果原模型不可用，请用 `--model provider/id` 切换。

Pi 支持 P4 和 P5 生成的线性 v3 文件。包含分支或采用更早格式的历史会被拒绝，不会自动转换。遇到不支持的历史时，请保留原文件并另开会话。

使用 [SDK](../README.md#sdk) 时，将 `SessionManager.open(path)`、`SessionManager.continueRecent(cwd)` 或 `SessionManager.inMemory(cwd)` 的返回值作为 `sessionManager` 选项传入 `createCodingAgent`。模型和流式请求函数由调用方提供。
