# 扩展需求工作流

[架构导航](../../ARCHITECTURE.md) · [需求与任务](../product/requirements.md) · [方案同步](../decisions/plan-synchronization.md)

## 节点定义与会话

[flowDefinition.ts](../../src/domain/flowDefinition.ts) 中的 `FlowDefinition` 用有序节点定义流程。每个节点有稳定的 `id`、显示名称 `title`、执行说明 `instruction`，还可以指定专用工具 `tools` 和初次打开的文档 `document`。创建需求时可用 [createRequirement](../../src/domain/requirements.ts) 的第五个参数传入另一套定义。定义随需求保存，模板改动不会打乱已有需求。

Codex 和 Claude 的节点会话共用 [requestFlow.ts](../../src/domain/requestFlow.ts) 中的 `nodeCapability`。每轮请求携带完整流程、当前与选中节点、前序成果、项目、任务、方案和工具参数格式。桌面端解析 CLI 的 JSON 回复并执行工具。普通文本只作为消息显示。

关联项目时，Ply2 在主项目的 `.ply2/requirements/<需求 ID>/` 维护 `product.md`、`technical.md` 和 `handoff.json`。两份 Markdown 可在项目或方案编辑器中修订。`handoff.json` 由执行器根据已应用的操作写入，包含节点成果、任务依赖与任务版本对应的审查、测试、修复和验收记录。节点、开发、审查和修复会话使用从磁盘读取的交接。已有需求在首次运行时补齐交接文件。未关联项目时由工作区提供上下文。 [方案同步](../decisions/plan-synchronization.md) · [交接读写](../../src/application/agentHandoff.ts)

默认流程见 `defaultFlow`。创建流程会复制定义并检查节点 ID。旧版默认流程由 `upgradePlanningDefinition` 补齐计划排序工具。选中历史节点时，`selectedNode` 指向历史会话，`flow.current` 仍指向实际待推进的节点。

## 工具调用

下面的回复在当前节点完成时提交交接摘要。

```json
{
  "message": "已核对产品范围。",
  "calls": [
    {"name": "advance_node", "arguments": {"summary": "按地区筛选订单，导出内容与列表筛选结果一致。"}}
  ]
}
```

通用工具 `get_workflow` 和 `read_task` 的结果通过下一轮请求的 `outputs` 返回给 Agent。`advance_node` 放在调用列表末尾，按定义顺序移交成果。专用工具按节点声明加载，实现在 [flowDeliverables.ts](../../src/domain/flowDeliverables.ts)。

设计节点用 `write_plan` 写入方案。开发计划节点通过 `workflow.plan.tasks` 获取当前任务树，用 `create_tasks` 批量创建任务，用 `parentId` 指定上级，用 `deps` 指定执行依赖。`arrange_tasks` 接收 `moves` 数组，每项包含 `taskId`、`targetId` 和 `position`，支持 `before`、`after`、`inside`。扩展时为工具提供名称、说明、JSON Schema 和执行函数，在节点的 `tools` 中引用名称即可复用现有侧栏与会话。

`create_tasks` 的每项可附带 `description` 字符串和 `acceptanceCriteria` 字符串数组，交给开发与独立审查会话。旧任务仍可省略这两项。使用 `read_task` 读取任务版本、范围、验收条件、变更路径与项目根目录、运行记录和当前版本的 `verification`。任务会话操作条展示同一份任务范围和验收条件。

## 验证

运行 `npm run verify -- requirements` 检查类型与领域规则，包括节点越序阻止、方案快照同步、任务依赖解锁和归档失效。实际 Agent、Git 和窗口交互可在 Windows 通过 `npm run test:windows -- -AutoDelivery` 验证。
