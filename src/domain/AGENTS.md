# 领域层协作

从 [产品行为](../../AGENTS.md#研发导航)和[架构索引](../../ARCHITECTURE.md)定位调用入口。领域代码接收工作区、需求或任务数据，负责可复用规则和状态派生。通过调用方提交状态，外部读写交给应用或平台层。

| 行为 | 状态权威与入口 | 验证 |
| --- | --- | --- |
| 阶段、依赖、修订和验收 | [workflow.ts](workflow.ts) 的 `done`、`waiting`、`invalidate`。人工确认同时核对任务版本、草稿和影响范围，见 [conversation.ts](conversation.ts) | [workflow](../../tests/workflow.test.mjs)、[conversation](../../tests/conversation.test.mjs) |
| 节点推进与方案 | [requestFlow.ts](requestFlow.ts) 核对节点权限和请求时快照，[flowDeliverables.ts](flowDeliverables.ts) 校验成果，[planChanges.ts](planChanges.ts) 更新共用文档 | [request-flow](../../tests/request-flow.test.mjs)、[flow-deliverables](../../tests/flow-deliverables.test.mjs) |
| 任务树、执行和收件箱 | [planTree.ts](planTree.ts) 使用 `parentId` 和同级顺序，[taskRuns.ts](taskRuns.ts) 使用 `deps`、会话和工作区占用 | [plan-tree](../../tests/plan-tree.test.mjs)、`npm run scenario -- dependency-blocked` |
| 文档身份与归属 | [documents.ts](documents.ts)、[explorer.ts](explorer.ts)、[sessionEditor.ts](sessionEditor.ts)。有本地路径时以项目根和文件路径定位 | [editor](../../tests/editor.test.mjs)、[plan-files](../../tests/plan-files.test.mjs) |

修改领域规则时用 `npm run check` 覆盖新旧输入，再选对应产品验证范围。涉及同一对象的多个入口时，检查同一状态更新能否通过这些入口被读到。
