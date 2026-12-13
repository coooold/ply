# 状态管理

[main.tsx](../../src/main.tsx) 在启动时加载 `Workspace`，并在渲染前整理中断的执行。运行期间，`edit(fn)` 在同一个工作区对象上变更状态，经 `trackPlanning` 记录规划变化，再触发重绘和排队保存。当前弹窗、跳转位置、项目读取结果和运行中的 `ChatRun` 由运行时状态管理。`exclusive` 用于串行处理界面独占操作。

| 状态 | 读写路径 | 回归入口 |
| --- | --- | --- |
| 当前需求、任务、节点、独立会话及编辑器 | [workflow](../../src/domain/workflow.ts) 定义 `Workspace`、`Request`、`Thread`。[sessionEditor](../../src/domain/sessionEditor.ts) 和 [requestFlow](../../src/domain/requestFlow.ts) 解析当前选择 | [节点推进](../../tests/request-flow.test.mjs)、[隔离桌面](../isolated.md) |
| 会话队列、并发和恢复 | [taskRuns](../../src/domain/taskRuns.ts) 的 `readyTurns` 检查阻塞和项目占用。[sessionActions](../../src/ui/sessionActions.ts) 先领取运行名额再执行。`recoverRuns` 将重启前的未完成执行整理为中断记录 | [任务调度与恢复](../../tests/task-runs.test.mjs) |
| 会话详情 | [ChatInsights](../../src/ui/ChatInsights.tsx) 从 `Thread` 与当前 `ChatRun` 派生上下文、用量和执行时间线。打开状态由 [Chat](../../src/ui/Chat.tsx) 中的弹层管理 | [隔离桌面](../isolated.md) |
| 独立会话的项目关联和删除 | [soloProjects](../../src/domain/soloProjects.ts) 解析当前轮次的项目候选，由用户选择后关联。[DeleteChat](../../src/ui/DeleteChat.tsx) 等待当前执行结束，再删除记录和草稿 | [项目候选](../../tests/solo-projects.test.mjs)、[隔离桌面](../isolated.md) |
| 任务变更与轮次恢复 | [taskRuns](../../src/domain/taskRuns.ts) 比对运行前后的文件快照并归属变更。[checkpoints](../../src/domain/checkpoints.ts) 保存有改动的轮次，恢复成功后更新任务版本与历史 | [任务检查点](../../tests/task-checkpoints.test.mjs)、`npm run verify -- native` |
| 审查、测试、修复、验收与待办 | [automation](../../src/domain/automation.ts) 按任务版本应用质量步骤。[workflow](../../src/domain/workflow.ts) 处理依赖和验收失效。[taskRuns](../../src/domain/taskRuns.ts) 从同一状态派生收件箱 | [任务版本](../../tests/workflow.test.mjs)、[收件箱](../../tests/schedule.test.mjs) |
| 需求自动推进、交付与合并 | [usePlanning](../../src/ui/usePlanning.ts) 为符合条件的新需求生成计划。[sessionActions](../../src/ui/sessionActions.ts) 根据 [autoDelivery](../../src/domain/autoDelivery.ts) 的条件排入下一节点。[useAutoMerge](../../src/ui/useAutoMerge.ts) 核对工作区后提交并调用 Git 合并 | [自动验收](../../tests/auto-delivery.test.mjs)、[提交归属](../../tests/commit-delivery.test.mjs)、`npm run test:windows -- -AutoDelivery -MergeBranch` |

新交互应先通过需求、任务或会话的身份定位对象。跨异步边界后重新核对原对象和版本。数据保存与恢复顺序见[持久化](persistence.md)。
