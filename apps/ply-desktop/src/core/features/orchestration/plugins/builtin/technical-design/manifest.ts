import { defineBuiltinNode } from '../_shared/define-builtin-node';
import { documentWritingSettings } from '../_shared/document-settings';
import { inputInterfaces, inputRequirements, port } from '../_shared/ports';

export const technicalDesignManifest = defineBuiltinNode('technical-design', '技术方案', {
  // Autospec: templates/change-plan.md and skills/autospec/stages/design.md
  ...documentWritingSettings(`# 技术方案
- 问题事实与证据：引用前置需求、基线与可靠证据；区分问题事实、推断和未知。
- 业务目标与规则：逐条对应验收标准。分析直接原因、系统或流程原因，以及业务与历史决策的理解偏差。
- 详细方案与取舍：比较至少两种可行替代方案，说明选择理由。明确模块边界、数据流、接口契约、错误与恢复语义；适用时给出数据迁移、兼容、灰度与回滚。
- 改动清单：按仓库、模块、文件、接口和测试列出改动；模块路径必须相对仓库，根目录用 "."。没有证据的路径或实现细节写成待确认问题；接口 ID 应唯一且可独立引用。
- 大需求如需拆分，给出各子需求目标、范围、依赖和预计工作量（1–3 天），说明串行顺序。
- 验证与证据：列出真实入口、测试输入、可观察副作用、最窄充分验证和应重审的变更条件；线上日志仅在适用时列出。不要把未执行验证写成通过。
- 记录风险、非目标、开放问题和后续改进。列出待人工审核项；已有审核时引用审核人、结论及对应版本证据，草案不代替签收。适用时用 Mermaid 展示组件、时序或状态。`),
  authoring: true,
  inputs: [inputRequirements],
  outputs: [port('document', 'technical.doc'), inputInterfaces],
});
