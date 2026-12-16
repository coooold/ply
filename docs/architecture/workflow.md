# 扩展需求工作流

[架构导航](../../ARCHITECTURE.md) · [需求与任务](../product/requirements.md) · [方案同步](../decisions/plan-synchronization.md)

## 节点定义与会话

[flowDefinition.ts](../../src/domain/flowDefinition.ts) 中的 `FlowDefinition` 用有序节点定义流程。每个节点有稳定的 `id`、显示名称 `title`、执行说明 `instruction`，还可以指定专用工具 `tools` 和初次打开的文档 `document`。创建需求时可用 [createRequirement](../../src/domain/requirements.ts) 的第五个参数传入另一套定义。定义随需求保存，模板改动不会打乱已有需求。

Codex 和 Claude 的节点会话共用 [requestFlow.ts](../../src/domain/requestFlow.ts) 中的 `nodeCapability`。每轮请求携带完整流程、当前与选中节点、前序成果、项目、任务、方案和工具参数格式。桌面端解析 CLI 的 JSON 回复并执行工具。普通文本只作为消息显示。

关联项目时，Ply 在主项目的 `.ply/requirements/<需求 ID>/` 维护 `product.md`、`technical.md` 和 `handoff.json`。两份 Markdown 可在项目或方案编辑器中修订。`handoff.json` 由执行器根据已应用的操作写入，包含节点成果、任务依赖与任务版本对应的审查、测试、修复和验收记录。节点、开发、审查和修复会话使用从磁盘读取的交接。已有需求在首次运行时补齐交接文件。关联项目的规划会话只在首轮上下文携带任务概览、交接决策和上游文档定位信息。Agent 可以从主项目读取 `upstreamPlans.path`，或以 `taskId` 调用 `read_task`，需要完整状态时调用 `get_workflow`。未关联项目时由工作区提供上下文。 [方案同步](../decisions/plan-synchronization.md) · [交接读写](../../src/application/agentHandoff.ts)

默认流程见 `defaultFlow`。创建流程会复制定义并检查节点 ID。旧版默认流程由 `upgradePlanningDefinition` 补齐计划排序工具。选中历史节点时，`selectedNode` 指向历史会话，`flow.current` 仍指向实际待推进的节点。

默认流程先在产品会话排入需求正文，再由调度器按已提交成果依次启动技术方案和开发计划。设计节点各自写入方案，随后节点读取已提交的上游文档及版本。每个节点保留独立的 `Thread`。手动发送和自动交接都由 Chat 发起，`role=user` 的正文即气泡内容，历史、项目知识和附件另作上下文。自动来源只用于标识和调度，不代表用户授权。成功的工具调用记录在本轮步骤里，原始回执以对应调用 ID 交给 Agent，不作为独立聊天消息。 [节点调度](../../src/domain/autoDelivery.ts) · [需求创建](../../src/domain/requirements.ts)

## 工具调用

下面的回复在当前节点完成时提交交接摘要。

```json
{
  "role": "assistant",
  "content": "已核对产品范围。",
  "tool_calls": [
    {
      "id": "call_1",
      "type": "function",
      "function": {
        "name": "advance_node",
        "arguments": "{\"summary\":\"按地区筛选订单，导出内容与列表筛选结果一致。\"}"
      }
    }
  ]
}
```

桌面端通过 CLI 传递标准函数调用消息。需要继续处理时，`messages` 保留原始 `assistant` 调用，每条 `tool` 结果用 `tool_call_id` 对应调用 ID。`advance_node` 放在调用列表末尾，按定义顺序移交成果。专用工具按节点声明加载，实现在 [flowDeliverables.ts](../../src/domain/flowDeliverables.ts)。

独立会话、节点和任务轮次均按上下文向 Agent 提供会话工具。节点可通过 `set_request_paused` 暂停或恢复需求。关联主项目后，三个规划会话接到交付委托时均可在 `advance_node` 设置 `deliver`，提交计划后才开始安排开发。计划已提交时可调用 `queue_development`。 [会话工具](../../src/ui/conversationTools.ts)

设计节点用 `write_plan` 写入方案。开发计划节点通过 `workflow.plan.tasks` 获取当前任务树，用 `create_tasks` 批量创建任务，用 `parentId` 指定上级，用 `deps` 指定执行依赖。`arrange_tasks` 接收 `moves` 数组，每项包含 `taskId`、`targetId` 和 `position`，支持 `before`、`after`、`inside`。扩展时为工具提供名称、说明、JSON Schema 和执行函数，在节点的 `tools` 中引用名称即可复用现有侧栏与会话。

`create_tasks` 的每项可附带 `description` 字符串和 `acceptanceCriteria` 字符串数组，交给开发与独立审查会话。旧任务仍可省略这两项。使用 `read_task` 读取任务版本、范围、验收条件、变更路径与项目根目录、运行记录和当前版本的 `verification`。

归档会话调用 `advance_node` 时先校验节点和任务，发布最终交接文件，再读取各关联仓库的完整 Git 状态。独立分支开启自动交付和自动合并时，归档会提交本需求的已知交付路径、方案和交接文件。原会话列出仍待提交的仓库和文件，提交后可在原节点重试。归档摘要和各仓库的交付提交标识保存到工作区，合并使用归档记录的提交。已归档需求读取磁盘上的交接快照，重新打开需求后恢复交接刷新。 [归档提交](../../src/application/commitDelivery.ts)

## 验证

运行 `npm run verify -- requirements` 检查类型与领域规则，包括节点越序阻止、方案快照同步、任务依赖解锁和归档失效。实际 Agent、Git 和窗口交互可在 Windows 通过 `npm run test:windows -- -AutoDelivery` 验证。
