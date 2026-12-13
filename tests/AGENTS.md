# 验证协作

遵循[黄金单测](../AGENTS.md#黄金单测)的筛选标准。从用户可操作的路径和可见结果选测试层。保存、接管、修订和恢复需检查关键的工作区及文件状态。新增回归时验证失败能被相应断言检出。

| 要验证的行为 | 入口与证据 |
| --- | --- |
| 领域规则、版本、依赖与兼容输入 | `npm run check` 验类型及 `tests/*.test.mjs`。直接调领域函数，比较实际状态和失败后状态 |
| 按产品范围选测 | 以 `editor`、`requirements` 或 `workspace` 为 `npm run verify --` 的目标，运行 TypeScript 类型检查和相关 Node 单测 |
| 原生 SQLite、Git 和桌面壳 | `npm run verify -- native`。依赖本机 CLI 或语言服务时使用 `npm run test:live` 或 `npm run test:lsp` |
| 真实窗口与目录选择器 | Windows 用 `npm run test:windows`，手验用[隔离桌面实例](../docs/isolated.md) |

`npm run verify -- changed` 按文件路径选测。`npm run verify:all` 跑全量，`npm run deliver` 验证后打包。报告和分项日志的位置见[交付指南](../docs/delivery.md)。真实桌面验收使用隔离实例和测试项目。
