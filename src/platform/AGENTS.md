# 平台层协作

平台层把前端对象转换成 [桌面 IPC](../../docs/architecture/desktop-ipc.md) 的参数和结果。SQLite 快照通过 [persistence.ts](persistence.ts) 排队写入，磁盘和 Git 通过 [projects.ts](projects.ts)、[planStorage.ts](planStorage.ts)、[gitFlow.ts](gitFlow.ts) 与 [taskChanges.ts](taskChanges.ts) 操作。

- 修改保存流程时先确定版本条件属于 SQLite、工作树或任务。跨状态编排参照 [planActions.ts](../application/planActions.ts) 和[持久化](../../docs/architecture/persistence.md)。
- 变更 IPC 协议时核对 TypeScript 参数、Tauri handler 以及 Rust 的成功和失败结果。用 `npm run verify -- native` 检查 Rust 边界，按改动在[隔离桌面实例](../../docs/isolated.md)核对实际调用。
