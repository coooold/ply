# 验证协作

从用户可操作的路径和可见结果选测试层。保存、接管、修订和恢复需检查关键的工作区及文件状态。新增回归时验证失败能被相应断言检出。

| 要验证的行为 | 入口与证据 |
| --- | --- |
| 领域规则、版本、依赖与兼容输入 | `npm run check` 验类型及 `tests/*.test.mjs`。直接调领域函数，比较实际状态和失败后状态 |
| 真实前端在桌面替身中的交互 | 以 `editor`、`requirements`、`workspace` 或 `ui/<名称>` 为 `npm run verify --` 的目标。顶层可执行 `.mjs` 是浏览器回归，与辅助模块分开放置 |
| 可重复的多步操作与故障复现 | `npm run verify -- scenarios` 或 `npm run scenario -- save-conflict [--hold]`。场景登记在 [scenarios/index.mjs](scenarios/index.mjs)，用同一生产前端构建和 [desktop-fixture.mjs](desktop-fixture.mjs) 的测试 IPC。共用构造和断言位于 [fixtures](fixtures/) 和 [assertions](assertions/) |
| 原生 SQLite、Git 和桌面壳 | `npm run verify -- native`，真实 WebView 与目录选择器手验见[隔离指南](../docs/isolated.md)。依赖本机 CLI 或语言服务时使用 `npm run test:live` 或 `npm run test:lsp` |

`npm run verify -- changed` 按文件路径选测。`npm run verify -- smoke` 跑关键浏览器回归及场景。`npm run verify:all` 跑全量，`npm run deliver` 验证后打包。报告、截图、状态、IPC 和 trace 的位置见[交付指南](../docs/delivery.md)。测试 IPC 使用独立数据，真实桌面验收使用隔离实例和测试项目。
