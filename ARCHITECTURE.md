# Ply2 架构导航

Ply2 是 Tauri 桌面应用。React 渲染需求、会话和编辑器，TypeScript 领域层承载工作区规则，Rust 接管 SQLite、Git、磁盘文件、模型 CLI 和语言服务。

| 行为 | 入口及调用路径 | 状态权威 | 入口验证 |
| --- | --- | --- | --- |
| 生成方案、推进节点、执行任务 | `NewRequest`／`Navigation` → `usePlanning`／`sessionActions` → `requirements`／`requestFlow`／`taskRuns` | `Request` 的流程定义、任务、依赖与会话 | `npm run verify -- requirements` |
| 浏览、编辑、保存、搜索 | `Editor`／`ProjectFiles`／`GlobalSearch` → `sessionEditor`／`explorer`／`useSearch` | `EditorState` 持有标签与草稿，Git 工作树持有项目文件 | `npm run verify -- editor` |
| 保存或恢复需求方案 | `Editor`／`sessionActions`／项目加载 → `planActions` → `planChanges` 与 `planStorage` | 设计任务 `Source` 是工作流快照，主项目 Markdown 是磁盘版本 | `npm run scenario -- save-conflict` 核对通用保存冲突，`npm run verify -- ui/parallel-plans` 核对方案同步 |
| 关联项目、写入或验证工作树 | `ProjectDialog`／`ProjectLinks`／`RunControls` → `platform` → Tauri → `native` | `Request` 存储项目归属，Rust 核对授权根、分支与内容 | `npm run verify -- workspace`、`npm run verify -- native` |
| 重启恢复 | `main.start` → `persistence.load` → `load` → SQLite。加载后恢复中断会话 | React 持有运行中的 `Workspace`，SQLite 持有已保存快照 | `npm run scenario -- workspace-restore`、隔离桌面重启 |

## 代码分层

- [应用入口](src/main.tsx) 创建工作区、连接 UI 和服务。`edit` 记录规划变化、刷新界面并排队保存。可跨入口复用的方案保存与恢复在 [应用操作层](src/application/planActions.ts)。
- [领域层](src/domain/AGENTS.md) 定义状态、规则与派生视图。[界面层](src/ui/AGENTS.md) 连接交互、会话生命周期和组件局部状态。搜索索引运行在 [Worker](src/searchWorker.ts)。
- [平台层](src/platform/AGENTS.md) 封装 WebView IPC。Tauri 的 [命令注册和启动装配](src-tauri/src/main.rs) 转交 [Rust 服务](native/AGENTS.md)。
- [测试导航](tests/AGENTS.md) 列出领域单测、桌面 IPC 替身场景和真实桌面验收入口。

## 继续阅读

- [状态管理](docs/architecture/state-management.md) · [持久化](docs/architecture/persistence.md) · [桌面 IPC](docs/architecture/desktop-ipc.md)
- [方案同步决策](docs/decisions/plan-synchronization.md) · [交付](docs/delivery.md) · [隔离开发](docs/isolated.md)
