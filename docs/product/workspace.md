# 工作区

工作区可关联多个本地 Git 项目。独立会话保存自己的项目范围，任务从需求继承项目范围，也可以指定关联项目。需求可使用默认分支、独立分支或独立 Worktree。

| 用户行为 | 入口 | 状态权威 |
| --- | --- | --- |
| 开始或删除独立会话 | [Navigation](../../src/ui/Navigation.tsx)、[DeleteChat](../../src/ui/DeleteChat.tsx) | 新建后直接输入消息，无需先选项目。右键删除时等待当前运行停止，移除会话、草稿和队列，保留项目文件。 |
| 讨论中关联项目 | [soloProjects](../../src/domain/soloProjects.ts)、[ChatLog](../../src/ui/ChatLog.tsx) | Agent 按需查询已有项目，回复中按名称和路径展示候选项。点击「关联项目」后在原会话显示文件树和编辑器，下一轮使用新目录并继承对话历史。 |
| 添加项目、确认或取消 | [ProjectDialog](../../src/ui/ProjectDialog.tsx)、[main](../../src/main.tsx) | [Projects](../../native/src/repository.rs) 管理目录授权。`Workspace.projects` 保存前端目录及显示名，`useProjects` 加载 Git 路径、分支及 HEAD |
| 关联主项目、切会话或文件 | [ProjectLinks](../../src/ui/ProjectLinks.tsx)、[Navigation](../../src/ui/Navigation.tsx) | [directories](../../src/domain/directories.ts) 解析请求范围，`requestScope` 提供需求项目，[taskRuns](../../src/domain/taskRuns.ts) 计算任务执行范围。`sessionEditor` 负责可见标签和草稿归属 |
| 使用工作树、合并或保留 | [NewRequest](../../src/ui/NewRequest.tsx)、[GitCompletion](../../src/ui/GitCompletion.tsx) → [gitFlow](../../src/platform/gitFlow.ts) | `Request.gitFlow` 记录工作树、分支和完成状态，[Rust Git 流程](../../native/src/git_flow.rs) 执行实际 Git 操作 |
| 更改存储目录或重启 | [Settings](../../src/ui/Settings.tsx) → [桌面存储](../../src-tauri/src/storage.rs) | SQLite 快照恢复任务、会话和编辑器。存储目录选择及迁移由桌面端管理，项目文件仍在其 Git 工作树 |

## 验证

- `npm run verify -- workspace` 检查项目、设置、语言扩展、标签和会话。用 `npm run scenario -- multiple-projects` 核对会话作用域，用 `npm run scenario -- workspace-restore` 核对重新加载后的选择与草稿。
- 在真实桌面核对目录选择器、Git、SQLite、存储迁移和重启时，按[隔离开发和原生验收](../isolated.md)启动测试实例。
