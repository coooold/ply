# 状态管理

[main.tsx](../../src/main.tsx) 将加载后的 `Workspace` 交给 React。`edit(fn)` 在同一个工作区对象上执行变更，经 `trackPlanning` 追加实际规划事件，再触发 React 重绘和持久化。`exclusive` 用于界面独占的异步操作。项目列表、运行中的 `ChatRun`、弹窗和跳转目标由运行时状态承载。

| 需要判断的行为 | 读取或修改位置 | 验证 |
| --- | --- | --- |
| 当前需求、任务、节点和独立会话 | [workflow](../../src/domain/workflow.ts) 的 `Workspace`、`Request`、`Thread`。[sessionEditor](../../src/domain/sessionEditor.ts) 和 [requestFlow](../../src/domain/requestFlow.ts) 负责选择 | `npm run verify -- ui/session-workspace`、`npm run verify -- ui/request-flow-ui` |
| 何时允许运行以及停止后如何恢复 | [taskRuns](../../src/domain/taskRuns.ts) 的 `readyTurns`、`blocked`、`recoverRuns`。[sessionActions](../../src/ui/sessionActions.ts) 领取执行、写入检查点、完成或记录中断 | `npm run scenario -- agent-running`、`npm run scenario -- agent-failed`、`npm run scenario -- dependency-blocked` |
| 验收、待办与变更历史 | [workflow](../../src/domain/workflow.ts) 的 `done`、`waiting`、`invalidate`。[taskRuns](../../src/domain/taskRuns.ts) 派生待办。[planning](../../src/domain/planning.ts) 记录版本事件 | [workflow.test.mjs](../../tests/workflow.test.mjs)、[planning.test.mjs](../../tests/planning.test.mjs)、`npm run verify -- requirements` |
| 关联项目及文件归属 | [directories](../../src/domain/directories.ts) 解析项目范围。[explorer](../../src/domain/explorer.ts) 将任务源文件、需求文档和项目路径投影到文件树与编辑器 | `npm run verify -- workspace`、`npm run verify -- ui/parallel-plans` |

新入口应复用现有状态变更和身份规则。先确认操作作用于哪个需求和会话，再在跨异步边界之后核对原目标和版本。单测验证状态不变量，浏览器回归验证切换入口及重启后的可见结果。磁盘和数据库的保存顺序见[持久化](persistence.md)。
