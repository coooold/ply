import { defaultRequirementQualityGate } from '../../../api/plugins/requirement-quality-defaults';
import { defineBuiltinNode } from '../_shared/define-builtin-node';
import { documentWritingSettings } from '../_shared/document-settings';
import { inputBrief, port } from '../_shared/ports';

export const requirementsManifest = defineBuiltinNode('requirements', '需求分析', {
  // Autospec: templates/requirement.md and skills/autospec/stages/require.md
  ...documentWritingSettings(`# 需求文档
- 背景与问题：说明现状、受影响对象与可追溯来源；区分来源事实、本地补充证据和待证实的推断。
- 目标：列出要解决的业务问题、关键规则和预期结果，不把实现方案写成需求。
- 验收标准：逐条编号，写成可观察、可验证的结果，注明相应场景和边界条件。
- 边界与非目标：明确不做什么、关键前提以及待确认问题。证据不足时不要把猜测写成事实。
- 若预估超过 3 天，只记录总体目标、验收和待拆分提示，具体拆分留给技术方案阶段。
- 需要解释业务流程或状态流转时，用 Mermaid 图辅助说明。`),
  authoring: true,
  inputs: [inputBrief],
  outputs: [port('document', 'requirement.doc')],
});

export const REQUIREMENT_ANALYSIS_VERSION = '2.0.0';
export const REQUIREMENT_QUALITY_VERSION = '3.0.0';

export function isModernRequirementAnalysisVersion(version: string): boolean {
  return version === REQUIREMENT_ANALYSIS_VERSION || version === REQUIREMENT_QUALITY_VERSION;
}
export const requirementAnalysisHarness = `# 需求分析 Harness

## 工作方法
1. 先读已绑定的需求说明和需求目标。若已提供完整说明，直接以说明为主来源解析，不把目标短句替代完整正文；如提供文档链接，选择已接入的恰当只读工具读取文档。区分原始需求、链接实际正文、补充资料与推断，不把只有 URL 或摘要的资料当作已阅全文。
2. 使用已接入的知识库按业务实体、术语、流程和关联系统调研，补齐开发所需的业务规则、历史决策及上下游背景。优先权威、一手且与范围相关的知识来源；不要扩大需求范围。遇到工具未接入、权限不足、资料冲突或读不到全文，如实注明影响并请人补充，不虚构资料或阅读结论。
3. 输出第一版完整 Markdown，同时只把影响范围、规则、权限、数据或验收、无法从可靠资料判断的关键事项放入 questions。问题应独立、具体并说明为什么要澄清。待确认处显式留空或列假设，不阻止先提供可阅读草稿。
4. 收到澄清答复后继续：逐一吸收已回答的信息，保留确认的决策和证据，不重复询问已回答的内容。收到变更请求时以上一稿为基线定向修订，保留完全不受影响的章节，检查术语、条目和跨章节一致性。
5. 正文和结构化标题、目标、可观察验收条件、非目标、待澄清问题保持一致。验收指标未知时明确待确认；不得宣称已经验收或验证。必要时用 Markdown 表格或 Mermaid 围栏表达角色、流程和状态。

## Markdown 模板
# <需求标题>

## 1. 需求背景与目标
业务背景、待解决的问题、预期收益、成功指标与可观察验收条件。

## 2. 需求范围
本次实现范围、明确不实现的范围。

## 3. 业务术语
核心业务概念、名词定义、统一语义。

## 4. 角色与权限
操作主体、角色关系、权限及数据访问边界。

## 5. 现状与目标
当前系统行为、目标行为、新增或变更的能力。

## 6. 业务流程
主流程、分支流程、异常流程、跨系统交互。

## 7. 功能需求
按编号定义原子化功能；记录触发条件、输入、输出。

## 8. 业务规则
计算规则、判断条件、优先级、状态流转、约束。

## 9. 数据需求
业务实体、字段语义、数据关系、生命周期。

## 10. 非功能需求
性能、安全、一致性、可靠性、兼容性、可观测性。

## 11. 影响范围与兼容性
上下游依赖、存量数据、历史功能、灰度及回滚要求。

## 12. 需求澄清与决策
未明确事项、假设、已确认决策、需求来源；区分事实与推断。

## 13. 参考资料
列出实际读取的需求文档与知识库来源（标题、可追溯链接或标识）并注明各自支持的结论；未能读取的资料单独注明，不编造引用。`;

export const requirementAnalysisSectionTitles = Object.freeze(
  Array.from(requirementAnalysisHarness.matchAll(/^## \d+\. (.+)$/gmu), (match) => match[1])
);

export const requirementAnalysisManifest = {
  ...defineBuiltinNode('requirements', '需求分析', {
    version: REQUIREMENT_ANALYSIS_VERSION,
    config: 'config.requirement-analysis',
    settings: [
      {
        key: 'documentInstructions',
        label: '需求分析 Harness',
        description: '可更新来源读取、知识库调研、澄清修订方式和 Markdown 模板。仅对新建流程生效。',
        defaultValue: requirementAnalysisHarness,
      },
      {
        key: 'researchMcpTools',
        label: '需求调研 MCP 工具白名单',
        description:
          '每行填写 server:tool，仅填写已在 Codex 接入并确认无写入副作用的文档读取或知识库搜索工具。留空不授予 MCP 调研权限。',
        defaultValue: '',
      },
    ],
    authoring: true,
    decision: 'owner',
    inputs: [inputBrief],
    outputs: [
      port('document', 'requirement.doc'),
      // Intermediate drafts are versioned and exportable but never consumed by downstream nodes.
      port('draft', 'ply.requirements.draft', 'optional'),
    ],
  }),
  revisionOutput: 'document',
};

export const requirementQualityManifest = {
  ...requirementAnalysisManifest,
  version: REQUIREMENT_QUALITY_VERSION,
  settings: [
    ...(requirementAnalysisManifest.settings ?? []),
    {
      key: 'qualityGate',
      label: '需求质量门禁',
      description:
        '每行一条规则，最多 20 条，每条最多 500 字。全部通过才可签收，留空使用默认规则。修改仅对新建流程生效。',
      defaultValue: defaultRequirementQualityGate,
    },
  ],
  outputs: [...requirementAnalysisManifest.outputs, port('quality', 'ply.requirements.quality')],
};
