import { binding, publish, read } from '../../../api/plugins/handler-support';
import {
  technicalQualityRules,
  validateTechnicalQualityReview,
} from '../../../api/plugins/requirement-quality';
import {
  TECHNICAL_ANALYSIS_DRAFT_KIND,
  TECHNICAL_ANALYSIS_FORM_KIND,
  TECHNICAL_QUALITY_PROOF_KIND,
  requirementDocumentSchema,
  technicalAnalysisConfigSchema,
  technicalAnalysisDraftSchema,
  technicalDocumentSchema,
  technicalQualityResultSchema,
} from '../../../api/plugins/schemas';
import { documentAnalysisHandler } from '../_shared/document-analysis-handler';
import { technicalMarkdownStructureIssue } from './analysis-template';
import { technicalDesignHarness } from './manifest';

export const technicalDesignQualityHandler = documentAnalysisHandler(
  {
    key: 'technical-design',
    kind: 'technical.doc',
    documentName: '技术文档',
    formKind: TECHNICAL_ANALYSIS_FORM_KIND,
    draftKind: TECHNICAL_ANALYSIS_DRAFT_KIND,
    proofKind: TECHNICAL_QUALITY_PROOF_KIND,
    draftReasons: { start: '正在根据已签收的需求设计技术方案', continue: '正在完善技术方案' },
    async readStart(ctx, host) {
      await read(host, binding(ctx, 'requirements'), requirementDocumentSchema);
      const { documentInstructions, qualityGate } = technicalAnalysisConfigSchema.parse(ctx.config);
      const prior = ctx.revision
        ? await read(host, ctx.revision.previous, technicalDocumentSchema)
        : undefined;
      const suggestion =
        prior?.markdown === undefined
          ? undefined
          : technicalAnalysisDraftSchema.parse({
              kind: 'technical',
              markdown: prior.markdown,
              questions: [],
            });
      return {
        documentInstructions: documentInstructions ?? technicalDesignHarness,
        qualityGate: technicalQualityRules(qualityGate),
        feedback: ctx.revision?.reason,
        ...(suggestion && { suggestion, qualityReviewAttempted: true }),
      };
    },
    draftContext(_ctx, { suggestion, feedback, answers }) {
      return {
        technicalAnalysis: {
          ...(suggestion && 'kind' in suggestion && { previous: suggestion }),
          ...(feedback === undefined ? {} : { feedback }),
          ...(answers === undefined ? {} : { answers }),
        },
      };
    },
    parseDraft(value) {
      const draft = technicalAnalysisDraftSchema.safeParse(value).data;
      if (draft && !technicalMarkdownStructureIssue(draft.markdown)) return draft;
    },
    parseReview(ctx, rules, value) {
      const result = technicalQualityResultSchema.safeParse(value).data;
      if (!result || !validateTechnicalQualityReview(rules, result)) return;
      if (
        result.technical?.modules.some(
          ({ repositoryId }) => !ctx.repositoryIds.includes(repositoryId)
        )
      )
        return;
      return result;
    },
    checkMarkdown: technicalMarkdownStructureIssue,
    async publishDocument(_ctx, host, draft, result) {
      const { technical } = technicalQualityResultSchema.parse(result);
      if (!technical) return;
      const document = technicalDocumentSchema.parse({
        ...technical,
        markdown: draft.markdown,
        questions: [],
      });
      const ref = await publish(host, 'document', 'technical.doc', document);
      const interfaces = await publish(host, 'interfaces', 'technical.interfaces', {
        interfaces: document.interfaces,
      });
      return { document: [ref], interfaces: [interfaces] };
    },
  },
  true
);
