# 桌面 IPC

前端通过 [persistence.ts](../../src/platform/persistence.ts) 的 `invoke` 调用 `window.__TAURI__.core.invoke`。从 [main.rs 的命令注册表](../../src-tauri/src/main.rs) 追踪到 Rust handler 和具体服务。

| 行为 | 前端与命令入口 | Rust 业务权威 |
| --- | --- | --- |
| 加载和保存工作区 | [persistence](../../src/platform/persistence.ts) → `load`、`save` | [Store](../../native/src/lib.rs) 验证 SQLite 修订并提供原子快照更新 |
| 浏览、搜索、写入或验证文件 | [projects](../../src/platform/projects.ts)、[useSearch](../../src/ui/useSearch.ts)、[planStorage](../../src/platform/planStorage.ts) → `read_project`、`search_project_files`、`write_project`、`read_plan_file`、`write_plan_file` 等 | [repository](../../native/src/repository.rs) 解析授权根及相对路径，核对写入快照。项目写入及方案写入分别使用对应的快照格式 |
| 分支、工作树和任务变更 | [gitFlow](../../src/platform/gitFlow.ts)、[taskChanges](../../src/platform/taskChanges.ts) → [Tauri workflow](../../src-tauri/src/workflow.rs) | [git_flow](../../native/src/git_flow.rs) 操作 Git 工作树，[task_changes](../../native/src/task_changes.rs) 读取和提交任务关联的文件变更 |
| Agent 进度、结果和取消 | [ChatRun](../../src/ui/ChatRun.ts)、[persistence](../../src/platform/persistence.ts) → `ask`、`cancel_ask` | [Tauri main](../../src-tauri/src/main.rs) 按 `runId` 注册和取消。`Channel` 传执行事件，最终回复包含按序编号的补充事件。[agent](../../native/src/agent.rs) 实际启动 Codex 或 Claude |
| 语言支持 | [editorIntelligence](../../src/ui/editorIntelligence.ts)、[LanguageSettings](../../src/ui/LanguageSettings.tsx) → [Tauri language_tools](../../src-tauri/src/language_tools.rs) | [lsp](../../native/src/lsp.rs) 管理语言服务请求，[languages](../../native/src/languages.rs) 管理语言工具 |

新增命令时同步核对跨边界的字段命名、返回值与错误、Rust 注册表和测试替身。先用 `npm run verify -- ui/bridge` 或相关场景检查前端桥接，再用 `npm run verify -- native` 检查 Rust。WebView、系统对话框和已安装 CLI 的行为用[隔离桌面实例](../isolated.md)验收。替身和原生验证的职责见[测试导航](../../tests/AGENTS.md)。
