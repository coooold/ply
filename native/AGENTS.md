# Rust 服务协作

Tauri 在 [src-tauri/src/main.rs](../src-tauri/src/main.rs) 装配服务和注册命令。这里的 `ply_store` crate 管理真实磁盘、SQLite、Git、Agent CLI 和语言服务。调用和数据形状见[桌面 IPC](../docs/architecture/desktop-ipc.md)。

| 行为 | 入口和权威 | 验证 |
| --- | --- | --- |
| 工作区及全局配置保存 | [src/lib.rs](src/lib.rs) 的 `Store`，以 SQLite 修订号及事务为准 | `npm run verify -- native` |
| 项目身份、文件、方案、工作树 | [repository.rs](src/repository.rs)、[git_flow.rs](src/git_flow.rs)、[task_changes.rs](src/task_changes.rs)，以授权根、实际 Git 分支和文件快照为准 | Rust 测试和[隔离原生项目验收](../docs/isolated.md) |
| 模型进度、取消与测试运行 | [agent.rs](src/agent.rs)、[runner.rs](src/runner.rs)，以原生进程、执行事件和退出结果为准 | `npm run verify -- native`、`npm run test:live` |
| 语言服务请求与工具 | [lsp.rs](src/lsp.rs)、[languages.rs](src/languages.rs) | `npm run verify -- native`、`npm run test:lsp` |

真实 Git 文件和写入冲突用独立临时仓库验证。依赖已安装 CLI 或语言服务的测试通过显式入口运行，环境和作用域见[本地测试源文件](tests/)与[测试导航](../tests/AGENTS.md)。
