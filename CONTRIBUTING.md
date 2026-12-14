# 参与 Pi 开发

请使用可信的项目副本并遵守[开发规范](AGENTS.md)。使用真实文件或凭据测试前，请阅读[安全说明](SECURITY.md)。

## 本地环境

需要 Node.js 22.19 或更高版本。在仓库根目录执行以下命令。

```sh
npm ci --ignore-scripts
npm run hydrate:model-data
npm run check:model-data
npm run check
```

初始化模型数据时会读取 models.dev 和本地提供商定义。修改这些定义前，请阅读[模型目录指南](packages/ai/catalog/README.md)。通过 `./pi-test.sh` 或 `.\pi-test.ps1` 可以直接运行 TypeScript 源码，无需提前构建。

## 检查与测试

`npm run check` 会格式化源码，检查依赖、TypeScript 导入路径、包入口、运行时安装锁、类型和浏览器端导入。暂存前请检查命令产生的改动。工程脚本测试需要单独运行 `npm run test:scripts`。

在 Unix 环境中用 `./test.sh` 运行隔离测试。定向测试请在相应包目录下执行。Windows 的 Bash 测试要求在 PATH 中能找到 Git Bash，文件搜索测试需要 `rg` 和 `fd`。

```sh
cd packages/agent
node ../../node_modules/vitest/dist/cli.js --run test/agent-loop.test.ts test/agent.test.ts
cd ../coding-agent
node ../../node_modules/vitest/dist/cli.js --run test/suite/coding-session.test.ts test/suite/auto-compaction.test.ts test/local-cli.test.ts test/tui.test.ts test/chat-protocols.test.ts
```

[终端测试](packages/coding-agent/test/tui.test.ts)使用模拟屏幕和本地模拟模型，无需凭据。差异面板测试需要 Git。可用[离线测试框架](packages/coding-agent/test/suite/harness.ts)模拟模型回复和工具调用。其他回归用例见[重构记录](_DOCS/REFACTOR-PLAN.md)。

## 修改依赖

直接依赖必须锁定到精确版本。运行 `npm install --package-lock-only --ignore-scripts` 更新根锁文件，再用 `npm run install-lock:coding-agent` 更新运行时依赖快照。检查两份文件的差异以及依赖中的安装脚本。快照中的内部包名指向注册表地址，安装本分支时请从仓库根工作区操作。

CI 会检查 `main` 和 `dev` 分支的改动并运行隔离测试。另一个工作流负责审计生产依赖。各工作区均为私有包。
