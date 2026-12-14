# 开发规范

## 沟通风格

- 回答简短、精确。
- 提交、议题、拉取请求（PR）评论和代码中禁止使用表情符号。
- 省去客套话和夸张的感谢。致谢时用「谢谢 @user」，避免「太感谢你了 @user！」。
- 只写直接、明确的技术说明。
- 使用清晰、简洁、易懂的语言。无法避免的术语要给出定义。
- 解释复杂设计和问题时，先说明问题，再给出具体示例或简短的执行过程，最后说明解决方案。解释方案为什么必要，并区分必要部分和可选的复杂设计。
- 优先说明具体行为并给出简短示例，避免抽象概括、术语堆积和缺乏解释的列表。
- 用户提问时，先回答问题，再修改文件或执行实现命令。
- 回应用户反馈或分析时，先明确说明是否赞同，再说明做了哪些改动。

## 代码质量

- 进行大范围修改前、编辑尚未完整读过的文件前，以及用户要求调查或审计时，都必须通读相关文件。大范围修改不能只依据搜索片段。
- 推荐修复方案前，先查看其他适配器、提供商、命令等同类实现如何处理相同问题，并遵循已有模式。采用不同设计时说明理由。
- 除非确有必要，否则禁止使用 `any`。
- 禁止通过 `in` 区分已知类型的联合成员，例如 `"report" in entry`。应使用带判别字段（例如 `kind`）的联合类型，通过 `switch` 判断。仅在信任边界处理未知值（网络输入、文件、Node 错误）、进行特性检测，或处理在版本升级前无法修改的存储格式和固定传输格式时，才允许使用 `in`。后一种情况需用注释解释原因。
- TypeScript 已保证类型时，禁止对已声明类型的参数、回调结果或变量做重复的运行时检查，包括 `typeof`、`instanceof`、`Array.isArray` 和结构检查。只在明确的信任边界验证，如网络输入和需要模式校验的参数。
- 禁止通过序列化比较值，包括 `JSON.stringify`、规范化 JSON 或拼接字符串键。这会在每次比较时分配内存，即便值未变化。共享对象优先比较引用，否则逐字段比较。比较两个名称集合时，先比较大小，再检查一方每个名称是否都在另一方。必须使用文本键时（如 `Map` 的键），只构造一次并复用。
- 仅有一个调用点、实现只有一行的辅助函数应内联。
- 外部 API 类型以 `node_modules` 中的声明为准，禁止猜测。
- **禁止内联导入**，包括 `await import()`、`import("pkg").Type` 和动态类型导入。全部使用顶层导入。
- 在 `packages/coding-agent` 中通过 `src/config.ts` 的辅助函数查找包资源。避免直接使用 `__dirname`，确保源码和构建产物的路径行为一致。
- 依赖过旧导致类型错误时，应升级依赖，禁止删除代码或降低实现能力来规避错误。
- 根配置检查的代码（`packages/*/src`、`packages/*/test`、`packages/ai/catalog`）只能使用可直接擦除的 TypeScript 语法，以兼容 Node 仅移除类型的运行模式。禁止使用参数属性、`enum`、`namespace`、`module`、`import =`、`export =` 及其他需要生成 JavaScript 的语法。应显式声明字段并在构造函数中赋值。
- 移除看起来是有意实现的功能或代码前，必须先征求用户同意。
- 除非用户要求，否则不保留向后兼容逻辑。
- 禁止直接修改 `packages/ai/src/models.generated.ts`。请按 `packages/ai/catalog/` 中的 README 修改模型目录定义，再重新生成。可以一并提交生成的 `models.generated.ts` 差异，包括上游元数据中与本次任务无关的变化。`packages/ai/src/providers/data/` 下的生成数据已被 Git 忽略，禁止暂存，也不要在 Git 历史中查找它们。

## 审查

- 多位审查者（子代理或其他会话）并行审查时，先收到的发现暂不分批汇报。等所有审查结束后，再提交一份合并报告。

## 命令

- 修改代码后必须运行 `npm run check`，保留完整输出，禁止用 `tail` 截断。仅修改文档时例外。提交前须处理所有错误、警告和提示。该命令不运行测试。
- 除非用户要求，否则禁止运行 `npm run build` 或 `npm test`。
- 禁止直接运行完整的 Vitest 套件。在仓库根目录运行 `./test.sh`，隔离凭据并执行非端到端测试。单个测试应在对应包目录下运行 `node ../../node_modules/vitest/dist/cli.js --run test/specific.test.ts`。
- 在仓库根目录运行 `npm run test:scripts` 测试工程脚本。
- 创建或修改测试文件后，必须运行该测试，持续调整测试或实现直至通过。
- `packages/coding-agent/test/suite/` 下的测试使用 `test/suite/harness.ts` 和模拟提供商（faux）。禁止使用真实提供商 API、密钥或付费令牌。
- 针对具体议题的回归测试放在 `packages/coding-agent/test/suite/regressions/<issue-number>-<short-slug>.test.ts`，并在测试旁注明议题编号。
- 临时脚本先写入临时文件（如 `/tmp` 下的文件），再执行并按需修改，用完后删除。禁止在 `bash` 命令中嵌入多行脚本。
- 除非用户要求，否则禁止提交。

## 依赖与安装安全

- 将 npm 依赖和锁文件的变化视作需要审查的代码。直接从注册表获取的依赖（含内部工作区依赖）须锁定到精确版本。
- 更新 `undici` 时，必须阅读目标版本的变更日志或发行说明，评估变更对功能的影响。
- 本地安装或更新使用 `npm install --ignore-scripts`，全新安装或 CI 环境使用 `npm ci --ignore-scripts`。除非用户要求，否则禁止执行生命周期脚本。
- 修改依赖元数据后，运行 `npm install --package-lock-only --ignore-scripts` 更新 `package-lock.json`。
- 需要重新生成 `packages/coding-agent/install-lock/` 时，运行 `node scripts/generate-coding-agent-install-lock.mjs`，通过 `--check` 或 `npm run check` 验证。包含生命周期脚本的新依赖必须先审查，再明确加入该脚本的允许列表，禁止擅自添加。
- 提交前钩子默认阻止提交锁文件。仅当用户要求提交锁文件改动时，才能设置 `PI_ALLOW_LOCKFILE_CHANGE=1` 放行。

## Git

同一工作目录中可能有多个 Pi 会话同时修改不同文件。影响其他会话未暂存、已暂存或未跟踪文件的 Git 操作可能覆盖其工作成果。必须遵守以下规则。

### 提交

- 只提交本次会话中由你修改的文件。
- 使用 `git add <path1> <path2>` 明确指定路径。禁止使用 `git add -A` 或 `git add .`。
- 提交前运行 `git status`，确认只暂存了自己的文件。
- 可随本次改动一并提交 `packages/ai/src/models.generated.ts`。
- 提交说明遵循 Conventional Commits，措辞简短，必要时注明作用域。

### 禁止执行的命令

以下命令可能破坏其他会话的工作或绕过检查。

- `git reset --hard`、`git checkout .`、`git clean -fd`、`git stash`、`git add -A`、`git add .`、`git commit --no-verify`。

### 变基冲突

- 仅解决自己修改过的文件中的冲突。
- 如果未修改的文件出现冲突，立即中止变基并询问用户。
- 禁止强制推送。

## 审查改动

审查 PR 时遵守以下规则。

- 未经用户明确要求，不得运行 `gh pr checkout`、`git checkout`、`git switch`，也不得通过其他方式将工作区切换到 PR 分支。
- 使用 `gh pr view`、`gh pr diff`、`gh api` 和本地的 `git show`、`git diff` 检查 PR 元数据、提交和差异，无需切换分支。
- 如需查看 PR 文件内容，使用 `gh api` 读取，或将文件获取到临时路径和临时引用后用 `git show <ref>:<path>` 查看，保持工作区不变。

## 变更日志

每个包各有一份 `packages/*/CHANGELOG.md`。

`## [Unreleased]` 下的子标题为 `### Breaking Changes`（需要迁移的 API 变化）、`### Added`、`### Changed`、`### Fixed` 和 `### Removed`。

- 新条目全部放在 `## [Unreleased]` 下。先通读该节，再追加到相应子节中，禁止重复创建相同子标题。
- 已发布版本的章节（如 `## [0.12.2]`）不可更改。
- 目标分支不是 `main` 时，禁止新增变更日志条目。

### 署名

- 内部修改（来自议题）示例为 `Fixed foo bar ([#123](https://github.com/earendil-works/pi/issues/123))`。
- 外部贡献示例为 `Added feature X ([#456](https://github.com/earendil-works/pi/pull/456) by [@username](https://github.com/username))`。

## 用户指令与规则冲突

如果用户指令与本文任何规则冲突，请先请求明确确认。只有得到确认后，才能按用户指令覆盖相应规则。
