# Ply2 架构导航

Ply2 的桌面外壳使用 Tauri。React 渲染需求、独立会话、项目文件与编辑器。TypeScript 领域层管理流程、任务版本和派生视图。Rust 负责 SQLite、磁盘、Git、Agent CLI 与语言服务。

| 要追踪的行为 | 从这里开始 | 状态依据 |
| --- | --- | --- |
| 创建需求、推进方案节点、分派任务 | [NewRequest](src/ui/NewRequest.tsx)、[Navigation](src/ui/Navigation.tsx) → [requirements](src/domain/requirements.ts)、[sessionActions](src/ui/sessionActions.ts) → [requestFlow](src/domain/requestFlow.ts)、[taskRuns](src/domain/taskRuns.ts) | `Request` 的流程、任务、依赖及各节点会话队列 |
| 独立会话、项目候选和附件 | [Chat](src/ui/Chat.tsx) → [sessionActions](src/ui/sessionActions.ts)、[conversationTools](src/ui/conversationTools.ts)、[useChatAttachments](src/ui/useChatAttachments.ts) | `Workspace.chats` 保存会话和关联。SQLite 按 ID 保存图片 |
| 审查、测试、修复与自动交付 | [sessionActions](src/ui/sessionActions.ts) → [automation](src/domain/automation.ts)、[autoDelivery](src/domain/autoDelivery.ts)。交付提交和合并由 [useAutoMerge](src/ui/useAutoMerge.ts) 编排 | 任务当前版本、变更快照、质量记录及项目 Git 状态 |
| 查看任务差异、评论、恢复轮次或提交 | [TaskChanges](src/ui/TaskChanges.tsx) → [checkpoints](src/domain/checkpoints.ts)、[taskChanges](src/platform/taskChanges.ts) → [Rust task_changes](native/src/task_changes.rs) | 任务保存归属与轮次，Git 工作树提供当前文件、分支与 HEAD |
| 打开、编辑、搜索文件并同步方案 | [Editor](src/ui/Editor.tsx)、[ProjectFiles](src/ui/ProjectFiles.tsx)、[GlobalSearch](src/ui/GlobalSearch.tsx) → [sessionEditor](src/domain/sessionEditor.ts)、[useSearch](src/ui/useSearch.ts)、[planActions](src/application/planActions.ts) | `EditorState` 保存页签和草稿，磁盘保存项目文件，方案任务保存工作流采用的快照 |
| 关联项目、切换分支或工作树、重启恢复 | [main](src/main.tsx)、[ProjectDialog](src/ui/ProjectDialog.tsx) → [persistence](src/platform/persistence.ts)、[gitFlow](src/platform/gitFlow.ts) → [Tauri](src-tauri/src/main.rs) | SQLite 保存工作区和目录授权，Rust 读取实际 Git 状态 |

## 阅读路径

- [需求与任务](docs/product/requirements.md)、[编辑器](docs/product/editor.md)和[工作区](docs/product/workspace.md)记录用户操作及对应回归入口。
- [状态管理](docs/architecture/state-management.md)、[持久化](docs/architecture/persistence.md)和[桌面 IPC](docs/architecture/desktop-ipc.md)说明状态流转、数据保存和原生命令。
- [工作流扩展](docs/architecture/workflow.md)说明流程定义、节点会话和 Agent 成果协议。
- [方案同步决策](docs/decisions/plan-synchronization.md)记录方案源文件和工作流快照的关系。
- [测试导航](tests/AGENTS.md)说明单测和原生桌面验收的入口。[交付指南](docs/delivery.md)覆盖安装包。[自动交付流程](docs/autopilot.md)覆盖仓库开发命令 `npm run auto`。


## 组件与文件写入

- [CodeMirror 6](https://codemirror.net/docs/guide/) 的模块化扩展提供语法高亮、查找替换、历史、光标及只读控制。esbuild 将语言模块打入应用包，运行时无需 CDN。[jsdiff](https://github.com/kpdecker/jsdiff) 用于同一套行差异预览。
- [Tauri 2](https://v2.tauri.app/develop/calling-rust/) 将文件与进程操作留在 Rust 命令层。[rusqlite](https://docs.rs/rusqlite/latest/rusqlite/struct.Transaction.html) 使用事务和版本比较保存本地状态。
- [cap-std](https://docs.rs/cap-std/latest/cap_std/fs/struct.Dir.html) 和 [cap-fs-ext](https://docs.rs/cap-fs-ext/latest/cap_fs_ext/trait.DirExt.html) 按授权目录句柄访问文件，逐级拒绝符号链接。[cap-tempfile](https://docs.rs/cap-tempfile/latest/cap_tempfile/struct.TempFile.html) 先在同目录写临时文件，再替换目标。仍需避免其他工具同时写入同一文件，最后一次核对和替换之间存在很短的竞争窗口。
