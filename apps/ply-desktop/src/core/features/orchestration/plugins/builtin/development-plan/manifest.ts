import { defineBuiltinNode } from '../_shared/define-builtin-node';
import { documentWritingSettings } from '../_shared/document-settings';
import {
  inputInterfaces,
  inputRequirements,
  inputScenarios,
  inputTechnical,
  port,
} from '../_shared/ports';

export const developmentPlanManifest = defineBuiltinNode('development-plan', '开发计划', {
  // Autospec: templates/planning-task.md and skills/autospec/stages/design.md
  ...documentWritingSettings(`# 开发计划
- 用任务表覆盖技术方案全部改动项。每个任务只有一个可独立验证的目标，记录唯一 ID、仓库、改动类型、改动文件、验证方式（已知时写可运行命令）、复杂度、前置依赖、风险和初始状态。
- 列出串行里程碑、任务执行顺序和可并行项。任务限制在单仓；相同文件区域冲突要合并或显式排序，大任务拆成可独立验证的小任务，高风险项标明额外评审或验证。
- 结构化里程碑与正文使用同一组任务 ID。用 dependencies 表达控制依赖，consumes 表达同一里程碑实际需要的上游提交，能基于接口契约并行时用 consumesInterfaces。依赖必须存在且无环；后续里程碑继承上轮签收基线，不填 baselineCommit；覆盖所有参与仓库。
- 每个里程碑给出可观察的验收条件，为实际执行预留验证结果、退出码、关联提交及阻断原因；末尾列总体校验和负责人确认项。不要虚构命令可执行、实际结果、提交或批准。
- 适用时用 Markdown 表格展示任务清单，用 Mermaid 展示依赖与执行顺序。`),
  authoring: true,
  decision: 'owner',
  inputs: [inputRequirements, inputTechnical, inputScenarios, inputInterfaces],
  outputs: [port('plan', 'development.plan')],
});

// v1 remains available for published templates that bind a separate interfaces artifact.
export const developmentPlanV2Manifest = {
  ...developmentPlanManifest,
  version: '2.0.0',
  inputs: [inputRequirements, inputTechnical, inputScenarios],
};
