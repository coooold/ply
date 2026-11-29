import { defineBuiltinNode } from '../_shared/define-builtin-node';
import { documentWritingSettings } from '../_shared/document-settings';
import { inputRequirements, inputTechnical, port } from '../_shared/ports';

export const testDesignManifest = defineBuiltinNode('test-design', '测试方案', {
  // Autospec: templates/testcase.md and skills/autospec/stages/testcase.md
  ...documentWritingSettings(`# 测试方案
- 测试范围：追溯需求验收项、接口契约和风险；注明不覆盖项及原因。
- 用例：每条验收至少对应一个唯一编号，覆盖正常、边界、失败及回归场景。每个用例写清前置条件、输入或 fixture 来源、步骤、预期和可观察的外部副作用。
- 选择单元、集成或真实入口验证。区分单仓（一个仓库 ID）/跨仓（多个仓库 ID）以及自动/人工，正文与结构化场景使用同一组 ID。尚无明确开发任务时，taskIds 留空。
- 只引用已知的执行命令；未验证不写成通过，不伪造退出码或证据。适用时用表格列出验收覆盖，用 Mermaid 说明复杂链路。`),
  authoring: true,
  inputs: [inputRequirements, inputTechnical],
  outputs: [port('plan', 'test.plan')],
});
