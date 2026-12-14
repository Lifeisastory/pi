# Pi 代码智能体精简计划

基线为 `73180a22a`。在 `dev` 上分阶段实施，`main` 用于跟踪上游。每阶段记录验证结果，先确保本地编程任务可以稳定运行，再定制 Agent Loop。

当前版本在 P7 的五个工作区基础上，通过固定版本的 `@earendil-works/pi-tui@1.10.0` 提供[轻量终端界面](../packages/coding-agent/docs/terminal.md)。在 PowerShell 运行 `.\pi-test.ps1`，输入 `/help` 查看命令。界面订阅 Agent 事件，沿用轻量会话、工具和压缩逻辑。P4 移除的旧交互模式和插件宿主未恢复。下文各阶段的包数量和依赖统计为当时的记录。

## 目标与边界

第一版提供 Node.js 命令行交互和单次运行。用户给出编程任务后，模型能搜索源码、读取文件、精确编辑、执行验证、根据错误继续修复，并在结束时报告变更和验证结果。用户可以中断任务、补充指令和恢复会话。

| 层次 | 保留的能力 | 后续调整 |
| --- | --- | --- |
| `packages/agent` | 多轮工具调用、流式事件、消息队列、中止、校验、异常反馈、并行和串行执行、生命周期钩子 | 先保持循环行为，确认无代理需求后移除 `proxy.ts` |
| `packages/ai` | 消息、流式解析、模型协议、重试、用量、上下文限制和 Faux Provider | 按实际模型和登录需求裁剪接口、模型目录、认证、图片生成、预热和兼容层 |
| `packages/coding-agent` | 工具、提示词、项目规范、上下文压缩、会话存储、CLI | 用轻量会话控制器组织这些能力，移除通用插件生态和复杂界面 |
| `packages/schema`、`packages/telemetry` | 工具参数校验、模型层依赖的追踪接口 | 先保留，用现有事件评估耗时、用量和错误 |

预期调用路径为 `CLI → CodingSession → Agent → runLoop → 模型或工具 → 结果回写`。CLI 订阅事件展示进度。工具只承担参数定义、执行和结果返回。会话层管理配置、项目指令和历史，循环层负责调度。

## 实施顺序

### P0　建立回归基线

- 记录提交、工作区、运行环境和目标包依赖。选取可离线重放的现有测试，在 P1 前后用相同命令运行。
- 覆盖普通回复、多轮调用、工具失败与恢复、用户中断、文件读写与搜索、同文件并发、Shell、会话恢复和上下文压缩。
- 保留原评测中有用的断言。无工具对话应返回预期文本、无错误且可统计模型和用量。工具场景应记录执行顺序、结果及用量。用模拟响应验证调度，真实模型质量另行评估。

### P1　删除独立应用和外围运行时

| 目录 | 基线跟踪文件数 | 删除范围 |
| --- | ---: | --- |
| `apps/` | 4,096 | P2、P4 及桌面客户端 |
| `packages/chord/` | 1,246 | 跨进程对象运行时 |
| `packages/durable/` | 328 | 独立持久化运行时 |
| `packages/env/` | 84 | 远程执行环境和守护进程 |
| `packages/evals/` | 86 | 独立行为评测框架 |

基线共 7,933 个跟踪文件，上述目录共 5,840 个，约占 73.6%。文件数仅用于核对范围。保留 `agent`、`ai`、`coding-agent`、`codemode`、`mcp`、`schema`、`telemetry`、`tui` 八个主包及仍在使用的示例工作区。

1. 核对目录清单、分支、未提交变更和保留包的导入关系。
2. 移除上述目录及专用脚本、CI 作业。同步调整 npm 工作区、TypeScript 路径、Vitest 项目、检查和打包入口。
3. 使用 `npm install --package-lock-only --ignore-scripts` 刷新锁文件，核对剩余工作区与依赖。保留现有 CLI、TUI、模型和工具行为。
4. 重跑 P0 用例与根检查，确认有效配置和执行路径不再依赖已删除目录。记录未能验证的部分。

### P2　分离工具执行和渲染

保留 `read`、`write`、`edit`、`grep`、`find`、`ls`、`bash`、`powershell`，按平台选择 Shell。保留差异计算、路径解析、输出截断、同文件写入队列、超时和取消。逐个将工具改为实现 `AgentTool`，将渲染移至事件订阅层。处理 `read` 经图片转换引入 TUI 的依赖。验收时工具可独立于插件和终端界面运行。

### P3　实现轻量会话和 CLI

用 `createCodingAgent()` 组装模型、提示词和工具。将 `core/agent-session.ts` 的必要行为迁入 `CodingSession`，保留流式输出、中断、进程退出清理和会话恢复。提供基于 `readline` 的交互模式和单次命令。使用相同模拟任务对照新旧入口的消息与工具执行结果。

### P4　清理通用扩展和界面

新入口通过回归后，移除 RPC、扩展加载器、插件包管理、MCP、CodeMode、工具发现、完整 TUI、主题和快捷键配置、HTML 导出、报告上传、Bun 专用入口。同步清理设置、导出、打包资源及依赖，确认无直接或间接引用后再移除 `mcp`、`codemode`、`tui` 包。保留 Agent 层钩子。

### P5　裁剪模型和认证

按已确认范围保留 OpenAI Completions（含 DeepSeek）、OpenAI Responses、Anthropic Messages 和 API Key 认证。通过 `packages/ai/catalog/` 和生成流程调整模型目录。逐协议测试流式文本、工具参数、错误、取消及用量。

### P6　精简会话、上下文和提示词

以 JSONL 保存和恢复会话，保留长上下文压缩、工具调用与结果配对、工作目录和 `AGENTS.md`。移除不再需要的分支树、分支摘要、迁移和远程目录。移除 Skills 加载和注入，保留自定义提示词。验证长任务压缩后能继续修改文件并恢复会话。

### P7　收尾工程配置

清理无效样例、文档、发布脚本、依赖和旧配置。保留许可证、开发说明和有效测试。从干净安装验证 CLI、工程检查和核心回归。

### P8　定制代码任务循环

先用 `prepareRequest` 和 `transformContext` 注入任务上下文，用 `beforeToolCall` 和 `afterToolCall` 控制工具与记录变更，再用 `finishTurn` 和 `prepareNextTurn` 决定是否继续。按任务选择探索、计划、修改、验证、修复和差异复核步骤。评估迭代上限、重复调用检测和 Token 预算。用相同任务比较成功率、调用次数、耗时和用量后再修改调度核心。

## 验证与执行记录

根目录运行 `npm run check`。从各包目录运行下面的定向测试，避免触发真实模型端到端测试。依赖安装跳过生命周期脚本。需要模型数据时使用根目录的 `npm run hydrate:model-data`。

```sh
# packages/agent
node ../../node_modules/vitest/dist/cli.js --run test/agent-loop.test.ts test/agent.test.ts

# packages/coding-agent
node ../../node_modules/vitest/dist/cli.js --run test/tools.test.ts test/file-mutation-queue.test.ts test/powershell-tool.test.ts test/session-manager/file-operations.test.ts test/session-manager/build-context.test.ts test/compaction.test.ts test/session-manager/linear-history.test.ts test/suite/auto-compaction.test.ts test/windows-shell-config.test.ts
```

| 阶段 | 状态 | 记录 |
| --- | --- | --- |
| P0 | 已完成 | 2026-12-14，在 Windows、Node.js 26.15.0、npm 10.8.3 上建立基线 |
| P1 | 已完成 | 2026-12-14，移除五个目录中的 5,840 个文件、5 个专用工作流及 1 个专用浏览器测试入口 |
| P2 | 已完成 | 2026-12-14，八个工具可直接交给 Agent，独立入口不加载扩展或 TUI |
| P3 | 已完成 | 2026-12-14，新增轻量会话与 readline CLI，用同一离线任务对照新旧会话 |
| P4 | 已完成 | 2026-12-14，切换 CLI 与 SDK，删除旧会话、界面、扩展及对应工作区 |
| P5 | 已完成 | 2026-12-14，精简为三种聊天协议和 API Key 认证，保留自定义端点、图片输入和离线测试 |
| P6 | 已完成 | 2026-12-14，采用线性 v3 会话，接入自动压缩，验证长任务恢复 |
| P7 | 已完成 | 2026-12-14，清理上游发布与协作配置、开发脚本及文档，通过干净安装和核心回归 |
| P8 | 下一步 | 先通过会话钩子定制代码任务循环，再评估调度改动 |

### P0 与 P1 对照

两次测试均使用同一份模型目录数据和工具路径。Windows 下将 Git Bash、`fd` 和 `rg` 加入当前进程的 `PATH`。首次运行时部分测试找不到未构建的 `pi-schema`，因此在 `vitest.base.ts` 中为主入口和 `/formats` 添加源码映射，再采集删除前基线。未修改工具实现或放宽测试断言。

| 用例组 | P0 通过 / 失败 / 跳过 | P1 通过 / 失败 / 跳过 |
| --- | --- | --- |
| Agent 核心 2 个测试文件 | 81 / 0 / 0 | 81 / 0 / 0 |
| Coding Agent 6 个测试文件 | 240 / 10 / 8 | 240 / 10 / 8 |
| 合计 | 321 / 10 / 8 | 321 / 10 / 8 |

按名称和状态比对 Coding Agent 的 258 个用例，未发现变化。以下问题在删除前已复现，后续修改工具时应单独跟踪。

- `test/tools.test.ts` 有 9 项失败，涉及只读与不可读文件、带反斜杠的 grep 参数、Unicode 空格路径的符号链接与权限、`ENOTDIR` 回退和 Git Bash 工作目录格式。其中一例在路径组件为普通文件时改写了另一种空格拼写的候选文件，P2 应优先排查。
- `test/session-manager/file-operations.test.ts` 有 1 项失败。将目录权限设为 `0555` 后，Windows 下创建会话文件仍成功。

P1 另通过 `npm run check`、`npm ci --dry-run --ignore-scripts`、`git diff --check`、工作流 YAML 解析与作业依赖检查、Shell 语法检查、CLI 的 `--no-env --version` 和 `--no-env --help`。工作区链接指向 8 个主包和 3 个示例。根锁文件已刷新，Coding Agent 安装锁校验通过。

工程脚本的 16 个用例全部通过。Windows 上运行以下命令时，需将 `npm_execpath` 指向本机 npm 的 `bin/npm-cli.js`。

```sh
node --test scripts/check-pinned-deps.test.mjs scripts/sync-versions.test.mjs scripts/preview-packages.test.mjs
```

未运行完整构建、全量测试、真实模型请求或远程 CI。P1 保留 Agent Loop 和工具运行时代码。历史文档及旧注释的清理归入 P7。

### P2 工具执行入口

- 在 `packages/coding-agent/src/core/tools/execution/` 中实现八个 `AgentTool`。从 `@earendil-works/pi-coding-agent/tools` 导入 `createLocalTools(cwd)` 可取得六个文件与搜索工具及一个 Shell。Windows 默认使用 PowerShell，其他平台使用 Bash，第三个参数可指定 Shell。`createAllTools(cwd)` 同时提供两种 Shell。
- 保留现有 SDK 和 TUI 使用的 `create*ToolDefinition` 适配器。工具执行只返回内容和结构化结果，界面订阅事件并渲染。图片转 PNG 与终端注册已拆开，Agent Loop 和旧 CLI 的默认工具未改动。
- `scripts/check-entry-graphs.mjs` 检查 `./tools` 的运行时导入。将请求头格式化改为从 `pi-ai/utils/identity` 导入后，可达的工作区源码从 106 个文件降到 32 个。检查会阻止工具引入扩展、TUI、渲染器和整个 `pi-ai` 入口。

在与 P1 相同的 Windows 环境重跑基线。Agent 核心 81 项通过。Coding Agent 242 项通过、8 项失败、8 项跳过。两项原有失败已修复。路径中的普通文件会阻止工具尝试另一种空格拼写，避免误改其他文件。编辑时选定的符号链接若缺少目标，会报告原路径的访问错误。

其余 8 项均在 P1 已失败，涉及 Windows 文件与目录权限、grep 正则中的反斜杠和 Git Bash 工作目录格式。未改动原有测试断言。

另有 17 个测试文件、131 项定向用例通过，覆盖独立执行、提示词、参数约束、取消、图片转换、输出和渲染。新增的 `test/tool-execution-only.test.ts` 用 Faux Provider 驱动 Agent 顺序完成 `write → edit → read`，核对事件、实际文件及回传给模型的内容。可在 `packages/coding-agent` 目录运行以下命令复现。

```sh
node ../../node_modules/vitest/dist/cli.js --run test/tool-execution-only.test.ts
```

已验证 `npm run check`、`git diff --check`、从源码导入 `./tools` 并读取文件，以及原 CLI 的 `--no-env --version` 和 `--no-env --help`。未运行完整构建、全量测试或真实模型请求。

### P3 轻量会话与 CLI

在仓库根目录用 PowerShell 运行下列命令。源码入口要求本地已有依赖和模型目录数据。运行任务时会使用已配置的模型，工具可以修改工作目录中的文件并执行命令。

```powershell
# 查看参数
npm.cmd run --silent local --workspace packages/coding-agent -- --help
# 交互模式
npm.cmd run --silent local --workspace packages/coding-agent
# 单次任务
npm.cmd run --silent local --workspace packages/coding-agent -- -p "说明这个仓库的测试入口"
# 恢复当前目录最近一次会话
npm.cmd run --silent local --workspace packages/coding-agent -- --continue
```

可用 `--model provider/id` 选择模型，`--shell bash` 或 `--shell powershell` 切换 Shell，`--session 路径` 打开或创建 JSONL 会话，`--no-session` 仅在内存中保留消息。在交互终端中输入文本即可补充指令，按 Ctrl+C 中断当前任务，输入 `/exit` 退出。用 `--plain` 切换到逐行模式。逐行模式和单次任务将模型文本写入标准输出，将工具进度和错误写入标准错误。

- `src/coding-session.ts` 导出 `createCodingAgent()` 和 `CodingSession`。调用方提供模型和流式请求函数，可通过 `loop` 注入钩子。轻量会话使用现有 Agent 调度逻辑，在工具取消后阻止后续请求，结束时等待工具和事件处理完成，再释放会话资源。
- `src/cli/local.ts` 复用模型、凭据和用户级设置。新入口不自动信任项目级设置。`src/core/project-context.ts` 为两个入口读取项目指令。恢复时保留对话、工具结果和模型选择，按当前项目指令与可用工具重新生成系统提示词。
- `./coding-session` 的依赖检查限制在 123 个工作区源码文件以内，禁止引入原 AgentSession、扩展、TUI、MCP 和 CodeMode。原 `pi` 命令和 SDK 保留。新入口尚未启用原会话的自动压缩，长任务的上下文管理归入 P6。

离线对照使用同一组 Faux Provider 响应执行 `write → edit → read`。核对了用户和助手消息内容、工具调用 ID、结果、差异及文件内容。系统提示词和时间戳不参与对照。另验证了流式输出、补充指令、中断、资源清理、模型错误与两种会话恢复方式。以下定向测试在 `packages/coding-agent` 下运行，7 个文件共 102 项通过。

```sh
node ../../node_modules/vitest/dist/cli.js --run test/suite/coding-session.test.ts test/local-cli.test.ts test/tool-execution-only.test.ts test/resource-loader.test.ts test/suite/agent-session-tool-orchestration.test.ts test/session-manager/build-context.test.ts test/tool-system-prompt-contributions.test.ts
```

P3 重跑 P0 基线，Agent 核心 81 项通过，Coding Agent 242 项通过、8 项失败、8 项跳过，失败项与 P2 相同。上述定向测试与基线共享 `test/session-manager/build-context.test.ts`，不累计计数。已通过 `npm run check`、`git diff --check`、新入口帮助、原入口帮助与版本检查，并从 Node 直接导入 `./coding-session` 完成离线读文件任务。未运行完整构建、全量测试或真实模型请求。

### P4 切换主入口并清理外围功能

- `src/cli.ts` 作为 `pi` 和源码启动脚本的共同入口，发布时指向 `dist/cli.js`。P3 的启动命令继续有效。保留 `auth` 子命令、`--version` 和 `--list-models`。全局设置只读取模型、思考级别、请求、图片和 Shell 等相关字段。登录不再自动添加 MCP 服务。
- SDK 主入口改为 `createCodingAgent()`，使用方式见 [CLI 与 SDK 说明](../packages/coding-agent/README.md)。旧版 `createAgentSession()`、扩展 API 和 RPC 入口已移除。工具实现从 `core/tools/execution/` 移回 `core/tools/`，保留 8 种工具、Agent 钩子、项目指令、JSONL、压缩与分支摘要代码。自动压缩接入仍属 P6。
- 删除 `packages/{tui,mcp,codemode}` 和专用示例、测试、打包脚本及 CI。移除交互渲染、快捷键、主题、插件管理、工具发现、HTML 导出、报告上传和 Bun 入口。保留模型配置 Schema 生成器。其余历史文档与开发辅助脚本留给 P7，例如 `scripts/session-transcripts.ts --analyze` 仍依赖旧版 CLI 的 JSON 输出和工具白名单。
- 按 `scripts/check-entry-graphs.mjs` 的静态值导入统计，CLI 可达的工作区源文件从 529 个降至 277 个，SDK 主入口从 531 个降至 265 个。`./coding-session` 和 `./tools` 分别为 120 和 32 个。运行时安装锁含 109 个包。
- 回归测试直接核对写入、编辑、读取的工具调用 ID、文件内容、结果与恢复的消息。图片测试检查返回的图片及模型不支持图片的标记。已删除的界面折叠、展开渲染和登录时写 MCP 配置的断言不再执行。

在 Windows 上，Agent 核心 81 项通过。Coding Agent 32 个定向测试文件共 503 项通过、8 项失败、8 项跳过。失败仍为 P3 已记录的 8 项，其中 6 项与文件或目录权限有关，另两项涉及 grep 正则中的 Windows 路径和 Git Bash 工作目录格式。打包入口的两个模拟安装测试通过。源码 SDK 通过 Faux Provider 完成读取文件并回复的离线验证。

已验证 `npm run check`、`npm ci --dry-run --ignore-scripts`、模型 Schema 再生成、`git diff --check` 及源码 CLI 帮助和版本。未运行完整构建、全量测试或真实模型请求。

### P5 裁剪模型和认证

- 以 P4 提交 `db761ca32` 为基线。内置目录生成了 57 个聊天模型，Anthropic 16 个、DeepSeek 2 个、OpenAI 39 个。保留自定义兼容端点、图片输入、Faux Provider、错误处理和用量统计。删除其他内置提供商、OAuth 和订阅登录、图片生成、分类器、独立 `pi-ai` 命令及相关依赖。未修改 Agent 循环。
- `models.json` 可以只覆盖内置提供商的 `api` 和 `baseUrl`。切换协议时丢弃原协议的兼容参数。内置 DeepSeek 的 ID 为 `deepseek-flash` 和 `deepseek-v4-pro`，本机的 `deepseek-v4-flash` 通过自定义模型配置提供。见 [模型与认证配置](../packages/coding-agent/README.md#models-and-api-keys)。
- 模型目录只接收支持的聊天协议。CLI 默认关闭远程目录请求。API Key 可从环境变量、全局 `models.json` 或 `auth.json` 读取。空凭据文件按未保存凭据处理，旧 OAuth 条目不参与认证，保存其他密钥时不删除这些条目。
- 按 P4 的静态导入统计口径，CLI 可达的工作区文件从 277 个降到 165 个，SDK 从 265 个降到 155 个。会话和工具入口仍分别为 120 和 32 个。运行时安装锁由 109 个包减至 35 个。
- [协议回归](../packages/coding-agent/test/chat-protocols.test.ts) 用模拟 HTTP 响应检查请求路径、认证头、流式文本、分片工具参数、用量、HTTP 错误和请求取消，覆盖自定义 DeepSeek、OpenAI 两种协议和 Anthropic Messages。另验证拒绝不支持的协议。

Windows 上定向离线测试通过 1,448 项，跳过 7 项。其中 AI 通过 1,084 项，Agent 通过 81 项，Coding Agent 通过 283 项。未重跑 P4 记录的 8 项 Windows 环境相关失败。源码 CLI 对本机 DeepSeek 和 OpenAI 的只读认证检查均返回 `ready`。已验证模型目录与配置 Schema 再生成、安装锁、`npm ci --dry-run --ignore-scripts`、`npm run check`、`git diff --check`。未运行完整构建、全量测试或真实模型请求。

### P6 线性会话与自动压缩

- 以 P5 提交 `d35a17b5c` 为基线。[线性 JSONL](../packages/coding-agent/docs/session-format.md) 沿用 v3，通过 `id` 和 `parentId` 校验顺序。兼容 P4 和 P5 生成的线性会话，拒绝含分支的文件、断链和旧版本。移除分支树、分支摘要、迁移、标签和上下文编辑。未迁移或改写用户已有的会话文件。
- 移除 Skills 加载及提示词注入，保留 `AGENTS.md` 和 `customPrompt`。模型来自内置数据及本地 `models.json`，不再请求远程目录或读写其缓存。CLI 静态可达的工作区文件从 165 个降到 163 个，SDK 从 155 个降到 150 个。会话和工具入口分别为 120 和 32 个。运行时安装锁从 35 个包减至 33 个。
- [自动压缩](../packages/coding-agent/docs/compaction.md) 默认启用。在会话层通过 `prepareRequest` 检查预算，保留调用与结果配对，将摘要追加到会话。恢复时使用最新摘要和保留的消息，重新加载项目指令。旧用量不再触发重复压缩。摘要由当前模型生成，可能产生额外费用，可用 `compaction.enabled` 关闭。单条消息或单组工具调用过大时仍可能超过窗口。
- [离线长任务测试](../packages/coding-agent/test/suite/auto-compaction.test.ts) 覆盖写入、压缩、继续编辑、重新打开会话和读取验证，以及连续压缩、摘要失败、中断和恢复时的用量估算。CLI 测试另覆盖禁用压缩和自定义提示词。

Windows 上定向测试通过 546 项，其中 Agent 81 项、Coding Agent 465 项，另有 3 项权限或符号链接测试跳过。会话文件写入失败测试改用创建冲突，避免依赖 Windows 目录权限位。未重跑 P4 其余 7 项 Windows 相关失败。已通过 `npm run check`、`npm run check:model-data`、`npm ci --dry-run --ignore-scripts` 和 `git diff --check`。未运行完整构建、全量测试或真实模型请求。

### P7 工程配置与干净安装

- 以 P6 提交 `7989c9ec7` 为基线。复现 `test/tools.test.ts` 的 7 项 Windows 失败。Windows 下用文件系统调用模拟 5 项权限拒绝，POSIX 继续使用真实权限位。grep 按字面量匹配参数，Git Bash 使用 `pwd -W` 返回 Windows 路径。未改动工具实现。
- PowerShell 启动器的 `--no-env` 补齐 DeepSeek，退出时恢复调用方环境变量。Bash 和 PowerShell 的提示写入标准错误，便于读取 JSON。用临时配置目录和假密钥验证三种内置提供商的认证检查。该选项不屏蔽配置文件中的凭据。
- 移除 117 个跟踪文件。根目录 `scripts/` 从 65 个文件降到 20 个。清理 npm 发布与预览、远程目录发布、Nix、历史会话分析和迁移、失效样例、上游贡献者门禁及项目内提示词和 Skills。保留源码运行、本地构建、模型生成、校验和有效测试。重新整理 [开发指南](../CONTRIBUTING.md)、[核心文档](../packages/coding-agent/docs/index.md) 和 [循环说明](../packages/coding-agent/docs/how-pi-works.md)。
- 五个工作区都标记为私有，依赖检查按 `packages/*` 扫描五个包，排除嵌套安装锁。SDK 主入口依赖上限收紧到 150 个工作区文件，轻量会话入口禁止加载生成的模型目录。CI 针对 `dev` 和 `main`，保留生产依赖审计。提交钩子继续检查锁文件和源码，格式化后不再自动暂存文件。
- 从根开发依赖移除 `pnpm` 和 `yaml`，从 AI 开发依赖移除 `canvas`。根锁的 packages 条目从 304 降到 269，保留的依赖版本和完整性哈希均未变动。运行时安装锁仍为 33 个包。Windows 干净安装从 212 个包降到 177 个。安装仍有间接依赖 `node-domexception@1.0.0` 的弃用提示。
- 在仓库外用 `npm ci --ignore-scripts` 安装，重新运行 `npm run hydrate:model-data` 和 `npm run check:model-data`。验证 57 个模型、CLI 帮助、版本和模型列表。通过 `npm run check`、模型配置 Schema 再生成、工作流 YAML 解析、Shell 语法、文档链接和 `git diff --check`。
- Windows 定向回归按用例去重后共 790 项通过、10 项跳过、0 项失败。工程脚本 18 项、Agent 81 项、AI 27 项、Coding Agent 664 项通过。Git Bash 传参测试增加从 PATH 查找非默认安装位置，单独复测后多覆盖 6 项。其余跳过项与平台、权限和符号链接有关。未运行完整构建、全量测试、真实模型请求或远程 CI。
