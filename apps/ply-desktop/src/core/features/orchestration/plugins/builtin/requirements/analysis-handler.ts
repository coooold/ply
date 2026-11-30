import { assertScope, binding, deliver, publish, read } from '../../../api/plugins/handler-support';
import {
  requirementQualityRules,
  validateRequirementQualityReview,
} from '../../../api/plugins/requirement-quality';
import {
  REQUIREMENT_ANALYSIS_DRAFT_KIND,
  REQUIREMENT_ANALYSIS_FORM_KIND,
  REQUIREMENT_QUALITY_PROOF_KIND,
  requirementAnalysisConfigSchema,
  requirementAnalysisDraftSchema,
  requirementAnalysisQuestionText,
  requirementBriefSchema,
  requirementDocumentSchema,
  requirementQualityResultSchema,
} from '../../../api/plugins/schemas';
import { documentAnalysisHandler } from '../_shared/document-analysis-handler';
import {
  defaultRequirementTemplateIssue,
  requirementMarkdownStructureIssue,
} from './analysis-template';
import { requirementAnalysisHarness } from './manifest';

const requirementsOptions = {
  key: 'requirements',
  kind: 'requirement.doc',
  documentName: '需求文档',
  formKind: REQUIREMENT_ANALYSIS_FORM_KIND,
  draftKind: REQUIREMENT_ANALYSIS_DRAFT_KIND,
  proofKind: REQUIREMENT_QUALITY_PROOF_KIND,
  draftReasons: { start: '正在读取资料并解析需求', continue: '正在继续分析需求' },
  async readStart(ctx, host, gated) {
    const brief = await read(host, binding(ctx, 'brief'), requirementBriefSchema);
    assertScope(
      ctx,
      brief.repositories.map(({ repositoryId }) => repositoryId)
    );
    const { documentInstructions, qualityGate } = requirementAnalysisConfigSchema.parse(ctx.config);
    const prior = ctx.revision
      ? requirementAnalysisDraftSchema.safeParse(
          await read(host, ctx.revision.previous, requirementDocumentSchema)
        ).data
      : undefined;
    // The engine grants only this node's previous immutable publication.
    return {
      documentInstructions: documentInstructions ?? requirementAnalysisHarness,
      suggestion: prior,
      feedback: ctx.revision?.reason,
      ...(gated && {
        qualityGate: requirementQualityRules(qualityGate),
        ...(prior && { qualityReviewAttempted: true }),
      }),
    };
  },
  draftContext(ctx, state) {
    const { researchMcpTools } = requirementAnalysisConfigSchema.parse(ctx.config);
    return {
      requirementAnalysis: {
        ...(state.suggestion &&
          'successCriteria' in state.suggestion && { previous: state.suggestion }),
        ...(state.sourceMaterialDraft ? { sourceMaterialDraft: true } : {}),
        ...(state.feedback === undefined ? {} : { feedback: state.feedback }),
        ...(state.answers === undefined ? {} : { answers: state.answers }),
        ...(researchMcpTools === undefined ? {} : { researchMcpTools }),
      },
    };
  },
  parseDraft(value) {
    return requirementAnalysisDraftSchema.safeParse(value).data;
  },
  parseReview(_ctx, rules, value) {
    const result = requirementQualityResultSchema.safeParse(value).data;
    return result && validateRequirementQualityReview(rules, result) ? result : undefined;
  },
  checkMarkdown(markdown, instructions, phase) {
    return (
      (instructions === requirementAnalysisHarness
        ? defaultRequirementTemplateIssue(markdown)
        : undefined) ??
      (phase === 'review' ? requirementMarkdownStructureIssue(markdown) : undefined)
    );
  },
  async publishDocument(ctx, host, draft, result) {
    const { goals, successCriteria, outOfScope } = requirementQualityResultSchema.parse(result);
    if (!goals || !successCriteria || !outOfScope) return;
    const brief = await read(host, binding(ctx, 'brief'), requirementBriefSchema);
    const document = requirementDocumentSchema.parse({
      title: brief.title,
      goals,
      successCriteria,
      outOfScope,
      markdown: draft.markdown,
      questions: [],
    });
    const ref = await publish(host, 'document', 'requirement.doc', document);
    return { document: [ref] };
  },
  async submitLegacy({ ctx, host, current, next, input, reviewDraft }) {
    let document =
      current.suggestion && 'successCriteria' in current.suggestion
        ? current.suggestion
        : undefined;
    if ('markdown' in input) {
      if (document) {
        const answered = new Set(current.answers?.map(({ question }) => question));
        document = {
          ...document,
          successCriteria: input.successCriteria,
          questions: document.questions.filter(
            (question) => !answered.has(requirementAnalysisQuestionText(question))
          ),
          markdown: input.markdown,
        };
      } else {
        const brief = await read(host, binding(ctx, 'brief'), requirementBriefSchema);
        document = {
          title: brief.title,
          goals: [brief.goal],
          successCriteria: input.successCriteria,
          outOfScope: [],
          questions: [],
          markdown: input.markdown,
        };
      }
    } else if (current.sourceMaterialDraft) {
      return reviewDraft(host, { ...next, draftError: '请核对资料稿正文并填写验收标准。' });
    }
    if (!document) {
      return reviewDraft(host, { ...next, draftError: '还没有可提交的需求文档。' });
    }
    if (document.successCriteria.length === 0) {
      return reviewDraft(host, { ...next, draftError: '请补齐可核对的验收标准后再提交。' });
    }
    if (current.documentInstructions === requirementAnalysisHarness) {
      const issue = defaultRequirementTemplateIssue(document.markdown);
      if (issue) {
        return reviewDraft(host, {
          ...next,
          suggestion: document,
          ...('markdown' in input && { manualDraft: true }),
          draftError: issue,
        });
      }
    }
    const ref = await publish(host, 'document', 'requirement.doc', {
      ...document,
      questions: document.questions.map(requirementAnalysisQuestionText),
    });
    return deliver(ctx, host, '需求文档已提交，等待负责人验收', { outputs: { document: [ref] } });
  },
} satisfies Parameters<typeof documentAnalysisHandler>[0];

export const requirementAnalysisHandler = documentAnalysisHandler(requirementsOptions, false);
export const requirementQualityHandler = documentAnalysisHandler(requirementsOptions, true);
