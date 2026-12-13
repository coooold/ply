# 需求与任务

当前桌面通过侧栏进入需求节点和任务，通过任务会话中的操作条处理送审、测试与验收。默认节点依次为产品方案设计、技术方案设计、开发计划拆解、代码评审、需求归档。节点推进写入节点摘要，任务验收由各自任务版本判定。

| 用户行为 | 入口 | 状态权威 |
| --- | --- | --- |
| 右键删除需求 | [Navigation](../../src/ui/Navigation.tsx)、[DeleteRequirement](../../src/ui/DeleteRequirement.tsx) | 确认后停止该需求的运行，按已保存的需求 ID 清理专属 Worktree 和本地分支。成功后移除需求及其任务和流程会话，保留独立会话、默认分支和共享工作区。清理失败可重试。 |
| 建需求、关联项目、生成初稿 | [NewRequest](../../src/ui/NewRequest.tsx)、[usePlanning](../../src/ui/usePlanning.ts) | [requirements](../../src/domain/requirements.ts) 创建需求与初始设计任务，`needsPlan` 跟踪初稿是否待生成 |
| 查看或执行当前流程节点 | [Navigation](../../src/ui/Navigation.tsx)、[sessionActions](../../src/ui/sessionActions.ts) | [flowDefinition](../../src/domain/flowDefinition.ts) 定义节点，[requestFlow](../../src/domain/requestFlow.ts) 绑定调用的节点并更新 `Request.flow.current`、`results` 与 `sessions` |
| 更新产品或技术方案 | [Editor](../../src/ui/Editor.tsx) 保存、节点工具 `write_plan` | 设计任务的 `files`、方案别名与项目 Markdown 按[方案同步规则](../decisions/plan-synchronization.md)更新 |
| 拆解、拖动和执行开发任务 | [Actions](../../src/ui/Actions.tsx)、[Navigation](../../src/ui/Navigation.tsx)、[RunControls](../../src/ui/RunControls.tsx) | [planTree](../../src/domain/planTree.ts) 管理 `parentId` 和同级排序。`Task.deps` 表示实际前置任务，[taskRuns](../../src/domain/taskRuns.ts) 根据依赖、暂停、待确认、工作区占用和并发决定何时开始 |
| 接管、确认修订、推进验收 | [RunControls](../../src/ui/RunControls.tsx)、[任务指令处理](../../src/domain/conversation.ts) | [workflow](../../src/domain/workflow.ts) 管理 `draft`、`talk.pending` 和版本。`done` 用当前 `rev` 核对审查、测试和验收，[planning](../../src/domain/planning.ts) 记录版本和验证事件 |
| 查看待办与任务变更 | [Navigation](../../src/ui/Navigation.tsx)、[TaskChanges](../../src/ui/TaskChanges.tsx) | 待办从工作区和会话状态派生。任务变更和行反馈关联具体任务与版本 |

根指南中的三种任务视图、需求与任务共用的 Diff 入口及任务详情确认流程属于产品目标。当前交互以侧栏任务树、任务变更页和会话操作条为实查入口。

在「任务变更 → 执行轮次」可查看 Agent 每轮修改的文件。恢复到一轮开始前会一并撤销本任务后续轮次的改动，更新任务版本并使旧验证失效。恢复前会核对当前分支、HEAD 和相关文件内容，保留检查点之外的文件和 Git 暂存区。

## 自动交付

新建需求关联本地 Git 项目后，选「自动交付」即可开始。普通「创建需求」仍保留手动推进和验收。自动交付使用同一份需求、任务、节点会话和收件箱。

1. 生成的产品和技术方案同步到主项目后，直接用两份文档进入计划拆解。设计文档不计入开发任务的验收进度。并发已满时等待空位。
2. 关联不同项目的独立任务可以并行。上下游按实际依赖执行，前置任务必须通过当前版本的验收。修复失败会携带对应审查或测试记录回到原开发会话。
3. 独立审查有明确通过结论、项目测试实际通过且磁盘文件与任务版本一致时自动验收。没有可运行的测试时尝试补齐。无进展、人工接管、外部改动或缺少决定时，点「去处理」或同一条收件箱待办。中断后点「继续执行」，保留本轮修复次数和已记录的局部改动。
4. 全部执行任务验收后自动整体评审、归档。发生版本变化时重新核对。「交付报告」可打开任务和文件差异，完整记录可导出。
5. 默认分支保留工作区改动。选择「独立分支」并勾选自动合并时，归档后提交本需求方案与已验收改动，按提交 SHA 合并到本地默认分支，恢复需求分支。无关变更、暂存内容不一致或冲突会暂停合并。独立 Worktree 沿用原有的手动完成操作。

## 验证

- `npm run verify -- ui/auto-delivery-ui` 从新建需求开始，使用临时 Git 仓库、真实 npm 测试与可复现的模型回复，检查两项并行任务、审查退回、测试失败、返修、下游解锁、归档和报告重载。
- `npm run verify -- ui/repair-resume-ui` 验证修复写入后中断恢复。`npm run verify -- ui/requirements-delivery` 验证合并时机、归属和重试。
- Windows 登录 Codex 后运行 `npm run test:windows -- -AutoDelivery -MergeBranch`，用隔离 WebView2、SQLite、临时 Git 项目和真实模型检查交付与合并。省略 `-MergeBranch` 测试默认分支。

- `npm run verify -- requirements` 覆盖创建、方案、节点、项目和会话。直接查看[节点和归档回归](../../tests/request-flow-ui.mjs)及[跨需求方案回归](../../tests/parallel-plans.mjs)。
- `npm run scenario -- dependency-blocked`、`npm run scenario -- requirement-paused` 验证依赖与暂停。修订范围、取消确认和旧验证失效由[任务指令单测](../../tests/conversation.test.mjs)和[工作流单测](../../tests/workflow.test.mjs)覆盖。
- `npm run verify -- ui/task-changes-ui` 覆盖轮次差异、恢复、外部文件改动冲突和恢复后的历史记录。
