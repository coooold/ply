import { defaultTechnicalQualityGate } from '../../../api/plugins/technical-quality-defaults';
import { defineBuiltinNode } from '../_shared/define-builtin-node';
import { documentWritingSettings } from '../_shared/document-settings';
import { inputInterfaces, inputRequirements, port } from '../_shared/ports';

const technicalDesignInstructions = `# 技术方案
- 问题事实与证据：引用前置需求、基线与可靠证据；区分问题事实、推断和未知。
- 业务目标与规则：逐条对应验收标准。分析直接原因、系统或流程原因，以及业务与历史决策的理解偏差。
- 详细方案与取舍：比较至少两种可行替代方案，说明选择理由。明确模块边界、数据流、接口契约、错误与恢复语义；适用时给出数据迁移、兼容、灰度与回滚。
- 改动清单：按仓库、模块、文件、接口和测试列出改动；模块路径必须相对仓库，根目录用 "."。没有证据的路径或实现细节写成待确认问题；接口 ID 应唯一且可独立引用。
- 大需求如需拆分，给出各子需求目标、范围、依赖和预计工作量（1–3 天），说明串行顺序。
- 验证与证据：列出真实入口、测试输入、可观察副作用、最窄充分验证和应重审的变更条件；线上日志仅在适用时列出。不要把未执行验证写成通过。
- 记录风险、非目标、开放问题和后续改进。列出待人工审核项；已有审核时引用审核人、结论及对应版本证据，草案不代替签收。适用时用 Mermaid 展示组件、时序或状态。`;

export const technicalDesignManifest = defineBuiltinNode('technical-design', '技术方案', {
  // Autospec: templates/change-plan.md and skills/autospec/stages/design.md
  ...documentWritingSettings(technicalDesignInstructions),
  authoring: true,
  inputs: [inputRequirements],
  outputs: [port('document', 'technical.doc'), inputInterfaces],
});

export const TECHNICAL_DESIGN_QUALITY_VERSION = '2.0.0';

export const technicalDesignHarness = `${technicalDesignInstructions}

## 工作方法
- 以锁定且已签收的需求文档为依据，不更改其目标和边界。区分仓库基线等已知事实、工程建议和待确认事项。
- 以当前技术稿为基线吸收澄清和反馈，保留未受影响的段落；未确认的假设不得写成已定事实。
- 只针对会影响方案、数据、一致性、接口或上线的关键取舍发起澄清。可先输出可阅读的 Markdown 草案。

## Markdown 模板
# <技术方案标题>

## 1. 背景、目标与边界
明确对应的需求目标与验收条件；列出工程非目标、约束和基线。

## 2. 方案对比与选型
介绍备选方案、适用范围、成本与风险，记录最终建议及理由。

## 3. 详细设计
描述架构、模块边界、数据和状态流转、错误与恢复语义。必要时用 Mermaid 表达。

## 4. 改动清单与接口
使用已绑定仓库的 ID 和仓内相对路径枚举受影响模块及其改动。列出带唯一 ID 的接口契约；无接口改动时明确说明。

## 5. 风险、兼容与上线
列出适用的数据迁移、兼容、灰度、降级、回滚和观测方案；不适用时说明原因。

## 6. 验证计划与待确认事项
关联需求验收条件，写明验证入口、预期结果和风险；区分待验证、已证实及未决问题。`;

export const technicalDesignQualityManifest = {
  ...defineBuiltinNode('technical-design', '技术方案', {
    version: TECHNICAL_DESIGN_QUALITY_VERSION,
    config: 'config.technical-analysis',
    settings: [
      {
        key: 'documentInstructions',
        label: '技术方案 Harness',
        description: '可更新起草、澄清修订方法及技术文档模板。仅对新建流程生效。',
        defaultValue: technicalDesignHarness,
      },
      {
        key: 'qualityGate',
        label: '技术文档质量门禁',
        description:
          '每行一条规则，最多 20 条，每条最多 500 字。全部通过才可签收，留空使用默认规则。修改仅对新建流程生效。',
        defaultValue: defaultTechnicalQualityGate,
      },
    ],
    authoring: true,
    decision: 'owner',
    inputs: [inputRequirements],
    outputs: [
      port('document', 'technical.doc'),
      inputInterfaces,
      port('draft', 'ply.technical-design.draft', 'optional'),
      port('quality', 'ply.technical-design.quality'),
    ],
  }),
  revisionOutput: 'document',
};
