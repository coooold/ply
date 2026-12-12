# 持久化

| 数据 | 写入入口与状态权威 | 恢复 |
| --- | --- | --- |
| 需求、任务、会话、标签、草稿与设置 | [persistence.ts](../../src/platform/persistence.ts) 序列化 `Workspace`。`save` 携带期望修订号，[Store](../../native/src/lib.rs) 在 SQLite 事务内比较修订并保存 `local` 快照 | `load` 校验结构，升级兼容字段并迁移方案与编辑器。应用启动时整理中断的执行检查点 |
| 项目目录授权、全局扩展和聊天图片 | [Store](../../native/src/lib.rs) 使用各自的 SQLite 表管理授权、配置与图片。会话用图片 ID 关联内容 | 桌面启动载入授权，分别按配置和图片 ID 读取 |
| Git 项目文件与需求方案 | [repository.rs](../../native/src/repository.rs) 在授权工作树中读取和比较写入。方案磁盘路径按需求 ID 隔离，需求任务持有当前工作流快照和验证版本 | 项目刷新与打开方案触发同步，编辑器草稿保留原读取基线。详见[方案同步](../decisions/plan-synchronization.md) |
| 存储目录 | [storage.rs](../../src-tauri/src/storage.rs) 在应用数据位置保存 `storage-root.json`，指向实际数据目录的 `ply2.sqlite3` | 启动时执行待迁移操作。默认目录及实际隔离路径以[隔离开发指南](../isolated.md)和启动日志为准 |

`persist` 串行提交工作区快照。`flush` 等待此前保存并传递失败，适用于随后需要核对磁盘或启动执行的操作。SQLite 修订与项目文件的文本、HEAD 和分支是独立校验条件。对两个存储都有效的操作需要明确先后顺序、失败表现和恢复行为。

## 验证

- `npm run scenario -- workspace-restore` 检查任务、编辑器和会话恢复，`npm run verify -- ui/parallel-plans` 检查方案副本同步、磁盘冲突与重启。
- `npm run verify -- native` 运行 SQLite 和文件读写相关的 Rust 测试。需要验证实际存储目录迁移和系统对话框时，按[隔离原生验收](../isolated.md)运行。
