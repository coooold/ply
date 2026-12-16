# 持久化

| 数据 | 存储与写入路径 | 恢复 |
| --- | --- | --- |
| 需求、任务、会话、轮次、页签、草稿与设置 | [persistence.ts](../../src/platform/persistence.ts) 将 `Workspace` 序列化为 `local` 快照，携带期望修订号调用 `save`。[Store](../../native/src/lib.rs) 在 SQLite 事务内校验并写入 | `load` 校验结构、升级旧数据并迁移方案或编辑器字段。[main.tsx](../../src/main.tsx) 在渲染前整理中断的执行 |
| 项目目录授权、全局扩展、会话图片 | [Store](../../native/src/lib.rs) 分别保存授权记录、扩展和图片。会话附件通过图片 ID 引用内容 | Tauri 启动时加载项目授权，扩展与图片通过各自 IPC 读取 |
| 项目文件和需求方案 | [repository.rs](../../native/src/repository.rs) 在授权目录中读取并比较写入。方案磁盘路径按需求 ID 隔离，需求任务保存工作流使用的快照 | 项目加载与打开方案通过 [planActions](../../src/application/planActions.ts) 同步。方案编辑直接更新工作区并排队写入项目，普通文件草稿保留读取基线 |
| 实际数据目录和工作树位置 | [storage.rs](../../src-tauri/src/storage.rs) 在应用数据位置保留 `storage-root.json`，数据目录下存放 `ply.sqlite3`，独立工作树也建在数据目录内 | 重启时处理待迁移设置，迁移失败时报告错误并继续使用原目录。正式目录见[主工作目录](../settings.md#主工作目录)，测试目录见[隔离开发](../isolated.md) |

## 写入与恢复边界

- `local` 工作区快照以明文存储，变更、检查点、会话历史、执行基线及审查报告中不小于 4 KiB 的文本按 SHA-256 去重，正文存入同库 workspace_content，主记录仅保留引用。旧数据在下次保存时转换。保存修订号、写入新正文和清理失去引用的正文同事务完成，加载时还原原始字段。主记录仍限制 16 MiB，节点消息沿用原豁免规则，草稿始终计入。项目授权、扩展配置和会话图片单独保存。
- `persist` 将快照串行送入保存队列。`flush` 等待队列并传递失败。需要在随后启动 Agent、操作 Git 或删除会话之前确认前序状态落盘时，调用方显式等待 `flush`。
- `Workspace.panelWidths` 保存侧边栏与对话栏的宽度偏好。拖动预览保留在界面中，松开鼠标或用键盘调整时保存偏好。旧快照沿用默认布局，窗口空间变化只影响当前显示宽度。
- 新执行写入 `Thread.active` 后在启动原生 Agent 前等待保存。运行中更新进度与部分回复。应用重启时从已保存检查点恢复可见的中断记录，用户可继续对应轮次。
- SQLite 修订、任务版本与 Git 工作树的分支、HEAD、文件内容分别核对。恢复任务轮次时，Rust 先检查并恢复磁盘快照，前端再更新任务变更、版本与恢复记录。方案编辑的同步顺序见[方案同步决策](../decisions/plan-synchronization.md)。

## 验证

- `npm run verify -- requirements` 检查方案快照同步和旧需求数据迁移的领域逻辑。
- `npm run verify -- native` 覆盖 SQLite、Git 与文件操作相关 Rust 测试。实际存储目录迁移和系统对话框用[隔离桌面实例](../isolated.md)验证。
