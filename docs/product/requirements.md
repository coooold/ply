# 需求与任务

当前桌面通过侧栏进入需求节点和任务，通过任务会话中的操作条处理送审、测试与验收。默认节点依次为产品方案设计、技术方案设计、开发计划拆解、代码评审、需求归档。节点推进写入节点摘要，任务验收由各自任务版本判定。

| 用户行为 | 入口 | 状态权威 |
| --- | --- | --- |
| 建需求、关联项目、生成初稿 | [NewRequest](../../src/ui/NewRequest.tsx)、[usePlanning](../../src/ui/usePlanning.ts) | [requirements](../../src/domain/requirements.ts) 创建需求与初始设计任务，`needsPlan` 跟踪初稿是否待生成 |
| 查看或执行当前流程节点 | [Navigation](../../src/ui/Navigation.tsx)、[sessionActions](../../src/ui/sessionActions.ts) | [flowDefinition](../../src/domain/flowDefinition.ts) 定义节点，[requestFlow](../../src/domain/requestFlow.ts) 绑定调用的节点并更新 `Request.flow.current`、`results` 与 `sessions` |
| 更新产品或技术方案 | [Editor](../../src/ui/Editor.tsx) 保存、节点工具 `write_plan` | 设计任务的 `files`、方案别名与项目 Markdown 按[方案同步规则](../decisions/plan-synchronization.md)更新 |
| 拆解、拖动和执行开发任务 | [Actions](../../src/ui/Actions.tsx)、[Navigation](../../src/ui/Navigation.tsx)、[RunControls](../../src/ui/RunControls.tsx) | [planTree](../../src/domain/planTree.ts) 管理 `parentId` 和同级排序。`Task.deps` 表示实际前置任务，[taskRuns](../../src/domain/taskRuns.ts) 根据依赖、暂停、待确认、工作区占用和并发决定何时开始 |
| 接管、确认修订、推进验收 | [RunControls](../../src/ui/RunControls.tsx)、[任务指令处理](../../src/domain/conversation.ts) | [workflow](../../src/domain/workflow.ts) 管理 `draft`、`talk.pending` 和版本。`done` 用当前 `rev` 核对审查、测试和验收，[planning](../../src/domain/planning.ts) 记录版本和验证事件 |
| 查看待办与任务变更 | [Navigation](../../src/ui/Navigation.tsx)、[TaskChanges](../../src/ui/TaskChanges.tsx) | 待办从工作区和会话状态派生。任务变更和行反馈关联具体任务与版本 |

根指南中的三种任务视图、需求与任务共用的 Diff 入口及任务详情确认流程属于产品目标。当前交互以侧栏任务树、任务变更页和会话操作条为实查入口。

## 验证

- `npm run verify -- requirements` 覆盖创建、方案、节点、项目和会话。直接查看[节点和归档回归](../../tests/request-flow-ui.mjs)及[跨需求方案回归](../../tests/parallel-plans.mjs)。
- `npm run scenario -- dependency-blocked`、`npm run scenario -- requirement-paused` 验证依赖与暂停。修订范围、取消确认和旧验证失效由[任务指令单测](../../tests/conversation.test.mjs)和[工作流单测](../../tests/workflow.test.mjs)覆盖。
