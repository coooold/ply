# 用户界面协作

先查[需求](../../docs/product/requirements.md)、[编辑器](../../docs/product/editor.md)或[工作区](../../docs/product/workspace.md)的现有入口，再读[根指南的视觉和交互约定](../../AGENTS.md)。

- [context.ts](context.ts) 连接工作区与交互。用 `edit` 提交工作区变化，组件局部状态保留视图临时状态。标签身份、任务状态、收件箱与依赖沿用领域派生结果。
- [Navigation.tsx](Navigation.tsx) 负责入口与状态展示，[Editor.tsx](Editor.tsx) 负责标签和保存，[Chat.tsx](Chat.tsx)、[sessionActions.ts](sessionActions.ts) 和 [ChatLog.tsx](ChatLog.tsx) 负责会话与执行。Chat 只保留标准消息流、输入和发送或停止生成。所有业务动作由 Agent 调用工具，在消息流中反馈。更改异步保存或切换逻辑时，回到原入口检查当前对象、草稿、焦点与失败反馈。
- 用 `npm run verify -- editor`、`npm run verify -- requirements` 或 `npm run verify -- workspace` 检查类型和相关单测。窗口布局、交互和系统文件对话框按[隔离原生验收](../../docs/isolated.md)在桌面应用中核对。
