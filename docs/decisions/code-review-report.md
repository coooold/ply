# 代码评审报告的生成与走读

需求整体 CR 先说明原有业务和本次变更，再沿实际执行流程走读代码。问题与验收失败留在相关行段，读者可以同时看到代码、触发条件和复验方法。

## 参考实践及取舍

| 一手资料 | 可借鉴的做法 | 在 Ply 的用法 |
| --- | --- | --- |
| 阿里巴巴 [Open Code Review 技能](https://github.com/alibaba/open-code-review/blob/main/skills/open-code-review/SKILL.md#step-3-verify-and-report)和[会话比较及导出](https://github.com/alibaba/open-code-review/blob/main/pages/src/content/docs/en/cli-reference.md#ocr-session-export) | 把行为影响与缺陷核查分开；沿触发条件复核到影响；未复查不计作已解决。支持离线 HTML。 | 先讲场景与新旧行为，再讲反例及证据边界。报告独立可读，但不引入 OCR 安装、会话库或另一套评审服务。 |
| 阿里云[云效 Codeup](https://help.aliyun.com/zh/yunxiao/user-guide/ai-intelligent-code-review)与[通义灵码](https://help.aliyun.com/zh/lingma/code-review-agent) | 从变更意图和项目约定出发，用调用关系说明范围，再给严重程度、位置和改法。 | 画出本次关键路径；同一根因影响不同角色时放在一起讲，源码路径和行号留在对应结论旁。 |
| [GitHub Copilot Code Review](https://docs.github.com/en/copilot/concepts/agent-capabilities/agent-powered-workflows-and-operations/code-review) 与 [CodeRabbit](https://docs.coderabbit.ai/overview/pull-request-review) | 在仓库上下文里审查，关联需求和验收条件；增量复审关注新变化。 | 同时核对方案、当前工作树和下游使用者，不能只看提交差异或上轮摘要。区分旧问题、本轮重现和证据缺口。 |
| [Claude Code Review](https://code.claude.com/docs/en/code-review) 与 [Cursor Bugbot](https://cursor.com/blog/building-bugbot) | 多角度查找，验证疑点、去重、按影响排序。 | 优先复现实质影响；同类反例放在一张对照表。不照搬固定并发数或投票门槛。 |

以上是公开文档对比，不是同一数据集上的产品排名或第三方服务实测。

## 生成和验收

- 当前 Agent 根据自然语言判断是否受托评审，自动阶段直接给出审查任务。[评审报告技能](../../skills/ply-review-report/SKILL.md)规定审查方法、文风与展示检查。主审准备单份 JSON，内置脚本按[可视化走读指引](../../skills/ply-review-report/references/visual-review.md)生成完整的离线 HTML。各入口原有的流程判定或交接消息不承担报告正文。
- 技术方案旁的 `review.html` 是会议稿。任务评审聚焦当前任务，整体评审覆盖整份需求；有阻塞也要交稿。会话或执行记录保留范围、候选版本、分工和验证证据。报告不是代码变更，不增加任务版本。桌面整体评审回读文件，避免拿上轮旧稿或中断留下的半篇 HTML 推进。命令行严格模式从本轮副本取回原稿，保留逐轮 HTML 和 `review.md`。审查模型只回传调度判定与问题状态，调度器从已收到的 HTML 自动关联该轮报告路径；独立验收仍按原规则另行核对。没有执行模型审查的普通自动验收不声称做过 CR。
- 正文仅有业务逻辑、技术方案和代码走读。读者可从旧业务定位迁移目标，按流程图和代码走读跟到可观察结果。已核实的审查问题及验收失败从对应行段打开，查看原因、影响、修法和复验。用离线浏览器检查投屏、窄屏、代码定位、弹窗和 A4 分页。

## 2026-12-15：将深度审查和可视化走读融入 Ply

- **审查方法。** 对照 Gstack [review](https://github.com/garrytan/gstack/blob/a95ff956a7d9a0f9f997173087eaaf3e942e334c/review/SKILL.md)、[检查清单](https://github.com/garrytan/gstack/blob/a95ff956a7d9a0f9f997173087eaaf3e942e334c/review/checklist.md) 与 [Review Army](https://github.com/garrytan/gstack/blob/a95ff956a7d9a0f9f997173087eaaf3e942e334c/review/sections/review-army.md)。Ply 在实际 CR 默认并行，不要求用户追加深度选项。先识别计划漏项和检查条件变化，各路按真实调用链独立找反例，再由主审核实触发条件、横向查同类问题、排除已有保护、按根因去重。[审查手册](../../skills/ply-review-report/references/deep-review.md)规定何时追到锁定版本的 SDK、如何标注只验证到中间值的结果。修复与否由用户或原有流程决定。
- **辅助程序。** Gstack 的分段加载、门槛变更扫描和结论复核会调用仓库级脚本及共享库。外部仓库按提交保存文件树；内置版改用 [review-scope.mjs](../../skills/ply-review-report/bin/review-scope.mjs) 和 Git，运行方式为 `node <脚本> <项目根目录> <基准提交或目标分支>`。脚本标出合并基点、未跟踪文件与增删的检查条件，不负责给出审查结论。桌面把内置资源随二进制分发，严格模式使用调度器所在版本，不依赖被审项目安装 Gstack、初始化其用户目录、联网或生成另一套审查记录。
- **模型与委派。** [Codex 原生子 Agent](https://developers.openai.com/codex/subagents) 使用 GPT-6.3 Astra / high，桌面与严格模式共用角色配置。[Claude 原生子 Agent](https://code.claude.com/docs/en/sub-agents) 和主审使用 Fable / high，主审指定 Opus 回退；[模型别名](https://code.claude.com/docs/en/model-config) 的实际版本由账号与网关决定。此次本机实测返回 Opus 5.5。切换是单轮的：普通聊天由会话工具提升，任务和整体评审由阶段路由，非评审沿用原选择。CLI 能力与配额决定实际并行度，调度器不按角色数量自动判定通过。
- **报告形式。** 参考 Visual Explainer [diff-review](https://github.com/nicobailon/visual-explainer/blob/916b21212eac7ed002d00ef5dd12695099775521/plugins/visual-explainer/commands/diff-review.md) 与[视觉指引](https://github.com/nicobailon/visual-explainer/blob/916b21212eac7ed002d00ef5dd12695099775521/plugins/visual-explainer/references/style-guide.md)。采用新旧路径对照和实际渲染检查。三栏走读将项目文件树、带 IDE 行号链接的代码差异和逐段标注合为一处；Mermaid 流程图和走读区随正文一起生成，不依赖在线服务。
