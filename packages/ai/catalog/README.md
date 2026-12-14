# 对话模型目录

[生成器](generate.ts)从 `providers/` 读取提供商定义，从 `families/` 读取各模型系列的能力规则，并通过 `sources/` 获取 models.dev 数据。DeepSeek 目录完全由本地定义，OpenAI 和 Anthropic 目录则由上游数据与本地规则共同生成。

在仓库根目录执行以下命令。前两项需要联网访问 models.dev。

| 场景 | 命令 | 作用 |
| --- | --- | --- |
| 首次检出源码 | `npm run hydrate:model-data` | 按现有索引补齐 Git 忽略的提供商 JSON 数据 |
| 修改了提供商定义 | `npm run generate:models` | 重新生成提供商模块、`src/models.generated.ts` 和 JSON 数据 |
| 验证本地目录 | `npm run check:model-data` | 检查生成的数据和清单是否一致 |

若已有发布的模型目录，可用[离线填充脚本](../scripts/hydrate-model-catalog.ts)为生成索引中的提供商筛选采用受支持 API 的对话模型。每个提供商内的模型 ID 必须唯一。视觉能力是对话模型的一种输入模态。
