# 线性会话格式

Pi 使用 UTF-8 编码的 JSON Lines 文件，每行一条记录。首行类型为 `session`，版本为 `3`，包含会话标识 `id`、时间戳 `timestamp` 和工作目录 `cwd`。其余条目按时间排列，每条包含唯一的 `id`、时间戳 `timestamp` 和父条目标识 `parentId`。首个条目的 `parentId` 为 `null`，后续条目的 `parentId` 必须等于前一条目的 ID。

| 记录类型 | 含义 |
| --- | --- |
| `message` | 对话消息，包括助手发起的工具调用及其结果 |
| `model_change`、`thinking_level_change` | 模型选择和思考级别 |
| `compaction` | 摘要和 `firstKeptEntryId`，也可包含文件详情和用量 |
| `usage` | 用量记录 |
| `session_info`、`custom` | 不进入模型上下文的元数据 |
| `custom_message` | 会进入上下文的自定义消息 |

[SessionManager](../src/core/session-manager.ts) 在恢复前检查整条记录链。重复 ID、断链、分支、未知条目类型或无效的摘要边界都会阻止恢复。当前版本不提供格式迁移或分支选择。

[压缩](compaction.md)会在文件末尾追加一条记录。重放时先加入最新摘要，再从 `firstKeptEntryId` 开始加入保留的消息。如果该 ID 指向摘要本身，摘要后只加入此后写入的消息。重放会跳过更早的摘要，原始消息仍保留在磁盘上。
