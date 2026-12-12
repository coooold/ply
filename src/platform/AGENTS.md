# 平台层协作

平台层把前端对象转换成 [桌面 IPC](../../docs/architecture/desktop-ipc.md) 的参数和结果。SQLite 快照通过 [persistence.ts](persistence.ts) 排队写入，磁盘和 Git 通过 [projects.ts](projects.ts)、[planStorage.ts](planStorage.ts)、[gitFlow.ts](gitFlow.ts) 与 [taskChanges.ts](taskChanges.ts) 操作。

- 修改保存流程时先确定版本条件属于 SQLite、工作树或任务。跨状态编排参照 [planActions.ts](../application/planActions.ts) 和[持久化](../../docs/architecture/persistence.md)。
- 变更 IPC 协议时核对 Tauri handler、Rust 返回值及浏览器替身的成功和失败形状。用 `npm run verify -- ui/bridge` 检查桥接，用 `npm run verify -- native` 检查 Rust 边界，再按改动运行相应产品验证。
