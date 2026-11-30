import { z } from 'zod';
import {
  ARTIFACT_READ,
  ARTIFACT_PUBLISH,
  AUTHORING_DRAFT,
  DELIVERY_INSPECT,
  REPO_INTEGRATE,
  REPO_TASK,
  REPO_TASK_COMMIT,
  VERIFICATION_RUN,
} from './capabilities';
import {
  bindingsSchema,
  idSchema,
  jsonSchema,
  pluginSettingTextSchema,
  refSchema,
  schemaRef,
  textSchema,
} from './protocol';
import type { NodeRegistry } from './registry';
import {
  MAX_REQUIREMENT_QUALITY_RULE_LENGTH,
  MAX_REQUIREMENT_QUALITY_RULES,
  requirementQualityRules,
  technicalQualityRules,
  validateTechnicalQualityReview,
  validateRequirementQualityReview,
} from './requirement-quality';

const items = <T extends z.ZodType>(item: T) => z.array(item).max(256);
const ids = items(idSchema);
const texts = items(textSchema);
const titleSchema = z.string().trim().min(1).max(500);
// Keep source whitespace (a leading indent can itself be Markdown syntax).
export const markdownDocumentSchema = z
  .string()
  .min(1)
  .max(128_000)
  .refine((value) => value.trim().length > 0, 'Markdown 正文不能为空');
export const documentAuthoringConfigSchema = z.strictObject({
  documentInstructions: pluginSettingTextSchema.optional(),
});
const markdownDocumentFields = { markdown: markdownDocumentSchema.optional() };

export const commitIdSchema = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
export const commitSchema = z.strictObject({ repositoryId: idSchema, commit: commitIdSchema });
export type Commit = z.infer<typeof commitSchema>;
const repoPath = z
  .string()
  .trim()
  .min(1)
  .max(512)
  .refine(
    (value) =>
      value === '.' ||
      (!value.includes('\\') &&
        !value.includes('\0') &&
        !value.includes(':') &&
        value
          .split('/')
          .every(
            (part) => part !== '' && part !== '.' && part !== '..' && part.toLowerCase() !== '.git'
          )),
    '模块路径必须位于仓库内'
  );
export const requirementBriefSchema = z.strictObject({
  title: titleSchema,
  goal: textSchema,
  // Preserve Markdown indentation and source text exactly as submitted.
  content: markdownDocumentSchema.optional(),
  repositories: items(
    z.strictObject({ repositoryId: idSchema, baselineCommit: commitIdSchema })
  ).min(1),
});
export const requirementDocumentSchema = z.strictObject({
  ...markdownDocumentFields,
  title: titleSchema,
  goals: texts.min(1),
  successCriteria: texts.min(1),
  outOfScope: texts,
  questions: texts,
});
export const requirementAnalysisConfigSchema = documentAuthoringConfigSchema.extend({
  researchMcpTools: pluginSettingTextSchema.optional(),
  qualityGate: pluginSettingTextSchema
    .refine((setting) => {
      const rules = requirementQualityRules(setting);
      return (
        rules.length <= MAX_REQUIREMENT_QUALITY_RULES &&
        rules.every((rule) => rule.length <= MAX_REQUIREMENT_QUALITY_RULE_LENGTH)
      );
    }, '需求质量门禁最多 20 条规则，每条最多 500 字。')
    .optional(),
});
export const technicalAnalysisConfigSchema = documentAuthoringConfigSchema.extend({
  qualityGate: pluginSettingTextSchema
    .refine((setting) => {
      const rules = technicalQualityRules(setting);
      return (
        rules.length <= MAX_REQUIREMENT_QUALITY_RULES &&
        rules.every((rule) => rule.length <= MAX_REQUIREMENT_QUALITY_RULE_LENGTH)
      );
    }, '技术文档质量门禁最多 20 条规则，每条最多 500 字。')
    .optional(),
});
export const TECHNICAL_ANALYSIS_FORM_KIND = 'ply.technical-design.analysis';
export const TECHNICAL_ANALYSIS_DRAFT_KIND = 'ply.technical-design.draft';
export const TECHNICAL_QUALITY_PROOF_KIND = 'ply.technical-design.quality';
export const REQUIREMENT_ANALYSIS_FORM_KIND = 'ply.requirements.analysis';
export const REQUIREMENT_ANALYSIS_DRAFT_KIND = 'ply.requirements.draft';
export const REQUIREMENT_QUALITY_PROOF_KIND = 'ply.requirements.quality';
export const REQUIREMENT_ANALYSIS_INTERRUPTED = 'REQUIREMENT_ANALYSIS_INTERRUPTED';
export const REQUIREMENT_ANALYSIS_FINISHED = 'REQUIREMENT_ANALYSIS_FINISHED';
const analysisQuestionText = z.string().trim().min(1).max(2000);
const analysisAnswer = z.string().trim().min(1).max(12_000);
const normalizeOption = (text: string) => text.normalize('NFKC').toLowerCase();
const customOption =
  /^(?:其它|其他|other|none of the above|以上(?:都不是|都不符合|皆非))(?:$|\s*[:：/／(（。.!！])/u;
const analysisQuestionOption = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .refine((text) => !customOption.test(normalizeOption(text)), '“其他”由界面提供，无需生成');
const generatedAnalysisQuestion = z.strictObject({
  question: analysisQuestionText,
  options: z
    .array(analysisQuestionOption)
    .min(2)
    .max(4)
    .refine(
      (options) => new Set(options.map(normalizeOption)).size === options.length,
      '同一道问题的选项不能重复'
    ),
});
const persistedAnalysisQuestion = z.union([analysisQuestionText, generatedAnalysisQuestion]);
export type RequirementAnalysisQuestion = z.infer<typeof persistedAnalysisQuestion>;

export function requirementAnalysisQuestionText(question: RequirementAnalysisQuestion): string {
  return typeof question === 'string' ? question : question.question;
}

const uniqueQuestions = (questions: readonly RequirementAnalysisQuestion[]) =>
  new Set(questions.map(requirementAnalysisQuestionText)).size === questions.length;
const analysisQuestions = z.array(persistedAnalysisQuestion).max(32);
const generatedAnalysisQuestions = z.array(generatedAnalysisQuestion).max(32);
export const requirementAnalysisClarificationSchema = z.strictObject({
  kind: z.literal('clarification'),
  questions: analysisQuestions.min(1).refine(uniqueQuestions, '澄清问题不能重复'),
});
/** Only the generated variants may validate a new Agent response. Old persisted job outcomes
 * may still be replayed through the compatible schema above and the draft schema below. */
export const requirementAnalysisGeneratedClarificationSchema = z.strictObject({
  kind: z.literal('clarification'),
  questions: generatedAnalysisQuestions.min(1).refine(uniqueQuestions, '澄清问题不能重复'),
});
const analysisAnswers = z
  .array(z.strictObject({ question: analysisQuestionText, answer: analysisAnswer.nullable() }))
  .max(128);
const analysisDraftFields = requirementDocumentSchema.extend({
  markdown: markdownDocumentSchema,
  successCriteria: texts,
});
export const requirementAnalysisDraftSchema = analysisDraftFields
  .extend({ questions: analysisQuestions.refine(uniqueQuestions, '澄清问题不能重复') })
  .refine(({ successCriteria, questions }) => successCriteria.length > 0 || questions.length > 0, {
    message: '草稿未列出验收标准时必须提出澄清问题',
    path: ['successCriteria'],
  });
export const requirementAnalysisGeneratedDraftSchema = analysisDraftFields
  .extend({ questions: generatedAnalysisQuestions.refine(uniqueQuestions, '澄清问题不能重复') })
  .refine(({ successCriteria, questions }) => successCriteria.length > 0 || questions.length > 0, {
    message: '草稿未列出验收标准时必须提出澄清问题',
    path: ['successCriteria'],
  });
export type RequirementAnalysisDraft = z.infer<typeof requirementAnalysisDraftSchema>;

export const technicalAnalysisDraftSchema = z.strictObject({
  markdown: markdownDocumentSchema,
  kind: z.literal('technical'),
  questions: generatedAnalysisQuestions.refine(uniqueQuestions, '澄清问题不能重复'),
});

export const requirementAnalysisFormSchema = z.union([
  z.strictObject({ kind: z.literal('finish') }),
  z.strictObject({
    kind: z.literal('clarify'),
    answers: z.array(analysisAnswer.nullable()).min(1).max(32),
    markdown: markdownDocumentSchema.optional(),
  }),
  z.strictObject({
    kind: z.literal('revise'),
    feedback: analysisAnswer,
    markdown: markdownDocumentSchema.optional(),
    successCriteria: texts.min(1).optional(),
  }),
  z.strictObject({ kind: z.literal('retry'), markdown: markdownDocumentSchema.optional() }),
  z.strictObject({
    kind: z.literal('save'),
    markdown: markdownDocumentSchema,
    successCriteria: texts.min(1).optional(),
  }),
  z.strictObject({ kind: z.literal('submit') }),
  z.strictObject({ kind: z.literal('review-quality'), markdown: markdownDocumentSchema }),
  z.strictObject({ kind: z.literal('sign-quality') }),
  z.strictObject({
    kind: z.literal('submit'),
    markdown: markdownDocumentSchema,
    successCriteria: texts.min(1),
  }),
]);

const interfaceSchema = z.strictObject({ id: idSchema, title: idSchema, contract: textSchema });
export const technicalDocumentSchema = z.strictObject({
  ...markdownDocumentFields,
  summary: textSchema,
  modules: items(
    z.strictObject({ repositoryId: idSchema, path: repoPath, description: textSchema })
  ).min(1),
  interfaces: items(interfaceSchema),
  questions: texts,
});
export const interfaceSetSchema = z.strictObject({ interfaces: items(interfaceSchema) });

const requirementQualityRulesSchema = z
  .array(z.string().trim().min(1).max(MAX_REQUIREMENT_QUALITY_RULE_LENGTH))
  .min(1)
  .max(MAX_REQUIREMENT_QUALITY_RULES);
const requirementQualityText = z.string().trim().min(1).max(500);
const requirementOutcomeItems = z.array(requirementQualityText).max(20);
const commonQualityResultSchema = z.strictObject({
  summary: requirementQualityText,
  checks: z
    .array(
      z.strictObject({
        ruleIndex: z
          .number()
          .int()
          .nonnegative()
          .max(MAX_REQUIREMENT_QUALITY_RULES - 1),
        passed: z.boolean(),
        score: z.number().int().min(0).max(100),
        evidence: requirementQualityText,
        suggestion: requirementQualityText.optional(),
      })
    )
    .min(1)
    .max(MAX_REQUIREMENT_QUALITY_RULES),
});
export const requirementQualityResultSchema = commonQualityResultSchema.extend({
  // With a passing review, use material from this exact Markdown instead of
  // carrying the older draft's hidden structured fields into downstream stages.
  goals: requirementOutcomeItems.min(1).optional(),
  successCriteria: requirementOutcomeItems.min(1).optional(),
  outOfScope: requirementOutcomeItems.optional(),
});
export type RequirementQualityResult = z.infer<typeof requirementQualityResultSchema>;

export const technicalQualityResultSchema = commonQualityResultSchema.extend({
  technical: technicalDocumentSchema.omit({ markdown: true, questions: true }).optional(),
});
export type TechnicalQualityResult = z.infer<typeof technicalQualityResultSchema>;

const requirementQualityReviewFields = z.strictObject({
  rules: requirementQualityRulesSchema,
  result: requirementQualityResultSchema,
});
const requirementQualityReviewSchema = requirementQualityReviewFields.refine(
  ({ rules, result }) => validateRequirementQualityReview(rules, result),
  '验收结果必须逐条对应锁定门禁规则，且未通过项需给出改进建议。'
);
export type RequirementQualityReview = z.infer<typeof requirementQualityReviewSchema>;
export const requirementQualityProofSchema = requirementQualityReviewFields
  .extend({ document: refSchema })
  .refine(
    ({ rules, result, document }) =>
      document.kind === 'requirement.doc' &&
      document.schemaVersion === 1 &&
      validateRequirementQualityReview(rules, result) &&
      result.checks.every((check) => check.passed),
    '门禁证明必须对应本次需求文档，且全部规则通过。'
  );

const technicalQualityReviewFields = z.strictObject({
  rules: requirementQualityRulesSchema,
  result: technicalQualityResultSchema,
});
const technicalQualityReviewSchema = technicalQualityReviewFields.refine(
  ({ rules, result }) => validateTechnicalQualityReview(rules, result),
  '技术文档验收结果必须逐条对应锁定门禁规则，通过时必须包含结构化技术交付。'
);
export const technicalQualityProofSchema = technicalQualityReviewFields
  .extend({ document: refSchema })
  .refine(
    ({ rules, result, document }) =>
      document.kind === 'technical.doc' &&
      document.schemaVersion === 1 &&
      validateTechnicalQualityReview(rules, result) &&
      result.checks.every((check) => check.passed),
    '门禁证明必须对应本次技术文档，且全部规则通过。'
  );

const requirementAnalysisContextSchema = z.strictObject({
  previous: requirementAnalysisDraftSchema.optional(),
  sourceMaterialDraft: z.boolean().optional(),
  researchMcpTools: pluginSettingTextSchema.optional(),
  feedback: analysisAnswer.optional(),
  answers: analysisAnswers.optional(),
});
const technicalAnalysisContextSchema = requirementAnalysisContextSchema
  .pick({ feedback: true, answers: true })
  .extend({ previous: technicalAnalysisDraftSchema.optional() });

export const requirementAnalysisCheckpointSchema = z.strictObject({
  documentInstructions: pluginSettingTextSchema,
  round: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  canRevise: z.boolean(),
  clarificationEnded: z.literal(true).optional(),
  suggestion: z.union([requirementAnalysisDraftSchema, technicalAnalysisDraftSchema]).optional(),
  sourceMaterialDraft: z.boolean().optional(),
  manualDraft: z.boolean().optional(),
  clarificationQuestions: analysisQuestions.optional(),
  feedback: analysisAnswer.optional(),
  pendingFeedback: z.boolean().optional(),
  pendingClarification: z.literal(true).optional(),
  answers: analysisAnswers.optional(),
  draftError: textSchema.optional(),
  /** Job identity for deduplicating error notifications during this failure. */
  draftFailure: z.strictObject({ id: idSchema, code: idSchema.optional() }).optional(),
  qualityGate: requirementQualityRulesSchema.optional(),
  qualityReviewPending: z.literal(true).optional(),
  qualityReviewAttempted: z.literal(true).optional(),
  qualityReview: z.union([requirementQualityReviewSchema, technicalQualityReviewSchema]).optional(),
  qualityError: textSchema.optional(),
  formId: idSchema.optional(),
  jobId: idSchema.optional(),
});
export type RequirementAnalysisCheckpoint = z.infer<typeof requirementAnalysisCheckpointSchema>;

export function hasUnappliedRequirementClarifications({
  sourceMaterialDraft,
  suggestion,
  clarificationQuestions,
  answers,
  pendingFeedback,
  pendingClarification,
}: RequirementAnalysisCheckpoint): boolean {
  if (clarificationQuestions?.length) return false;
  if (pendingFeedback && suggestion) return true;
  if (sourceMaterialDraft) return false;
  if (pendingClarification && suggestion) return true;
  if (!answers?.length) return false;
  return (
    suggestion?.questions.some((question) =>
      answers.some((answer) => answer.question === requirementAnalysisQuestionText(question))
    ) ?? false
  );
}

/** An existing draft can start a new clarification after a prior round ended. */
export function canReviseRequirementDraft(state: RequirementAnalysisCheckpoint): boolean {
  return (
    state.canRevise &&
    !!state.suggestion &&
    !state.clarificationQuestions?.length &&
    !state.pendingClarification &&
    // A replacement is allowed only when the preceding free-form feedback failed.
    (!state.pendingFeedback || !!state.draftError) &&
    !hasUnappliedRequirementClarifications({ ...state, pendingFeedback: undefined })
  );
}

export const testScenarioSchema = z.strictObject({
  id: idSchema,
  title: idSchema,
  scope: z.enum(['repository', 'bundle']),
  method: z.enum(['automatic', 'manual']),
  repositoryIds: ids.min(1),
  steps: texts.min(1),
  expected: textSchema,
  taskIds: ids,
});
export type TestScenario = z.infer<typeof testScenarioSchema>;
export const testPlanSchema = z.strictObject({
  ...markdownDocumentFields,
  scenarios: items(testScenarioSchema).min(1),
});

export const gateSchema = z.enum(['checked', 'accepted']);
export const developmentTaskSchema = z.strictObject({
  id: idSchema,
  repositoryId: idSchema,
  goal: textSchema,
  modulePaths: items(repoPath),
  baselineCommit: commitIdSchema.optional(),
  dependencies: items(z.strictObject({ taskId: idSchema, gate: gateSchema })).optional(),
  consumes: ids.optional(),
  consumesInterfaces: z.boolean().optional(),
});
export const developmentPlanSchema = z.strictObject({
  ...markdownDocumentFields,
  milestones: items(
    z.strictObject({
      id: idSchema,
      title: idSchema,
      goal: textSchema,
      acceptance: texts.min(1),
      tasks: items(developmentTaskSchema).min(1),
    })
  ).min(1),
});
export type DevelopmentPlan = z.infer<typeof developmentPlanSchema>;

export const taskCommitFormSchema = z.strictObject({ commit: commitIdSchema });
export const taskConfigSchema = developmentTaskSchema.pick({
  goal: true,
  modulePaths: true,
  baselineCommit: true,
});
export const milestoneConfigSchema = z.strictObject({ acceptance: texts.min(1), title: idSchema });
export const emptyConfigSchema = z.strictObject({});
export const integrateConfigSchema = z.strictObject({ baselineCommit: commitIdSchema.optional() });
export const archiveConfigSchema = z.strictObject({
  strategy: z.enum(['independent', 'merge-main']),
});

export const resultSchema = z.strictObject({
  scenarioId: idSchema,
  status: z.enum(['pass', 'fail', 'blocked']),
  detail: textSchema,
});
export type ScenarioResult = z.infer<typeof resultSchema>;
export const candidateSetSchema = z.strictObject({ candidates: items(commitSchema).min(1) });
export const testReportSchema = z.strictObject({
  candidate: refSchema,
  scenarios: refSchema,
  results: items(resultSchema),
});
export const deliveryReportSchema = z.strictObject({
  summary: textSchema,
  inputs: bindingsSchema,
  outputs: bindingsSchema,
  verification: items(resultSchema),
  questions: texts,
  candidate: refSchema.optional(),
  taskId: idSchema.optional(),
});
export const candidateReviewFormSchema = z.strictObject({
  summary: textSchema,
  findings: items(
    z.strictObject({ severity: z.enum(['blocker', 'note']), message: textSchema, taskIds: ids })
  ),
});
export const candidateReviewSchema = candidateReviewFormSchema.extend({ candidate: refSchema });
export const acceptanceFormSchema = z.strictObject({ results: items(resultSchema) });
export const acceptanceSchema = acceptanceFormSchema.extend({
  candidate: refSchema,
  scenarios: refSchema,
});
export const deliveryInspectionSchema = z.strictObject({
  kind: z.literal('delivery'),
  repositories: items(
    z.strictObject({
      repositoryId: idSchema,
      signedCommit: commitIdSchema,
      actualCommit: commitIdSchema.optional(),
      status: z.enum(['retained', 'merged', 'pending', 'missing']),
      observedBranch: idSchema.optional(),
      pinRef: idSchema.optional(),
      message: textSchema.optional(),
    })
  ).min(1),
});
export const archiveSchema = z.strictObject({
  ...archiveConfigSchema.shape,
  signedCandidate: refSchema,
  actualCandidate: refSchema,
  repositories: deliveryInspectionSchema.shape.repositories,
  markdown: textSchema,
});
export const runnerErrorSchema = z.strictObject({
  kind: z.literal('runner-error'),
  code: idSchema.optional(),
  message: textSchema,
  evidence: items(refSchema).optional(),
});

export const repoTaskRequestSchema = z.strictObject({
  repositoryId: idSchema,
  ...taskConfigSchema.shape,
  inputs: bindingsSchema,
  execution: jsonSchema.optional(),
});
export const repoTaskResultSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('task'),
    taskId: idSchema,
    conversationId: idSchema.optional(),
    workspaceId: idSchema.optional(),
  }),
  runnerErrorSchema,
]);
export const repoTaskCommitRequestSchema = commitSchema.extend({ taskId: idSchema });
export const repoTaskCommitResultSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('validated') }),
  runnerErrorSchema,
]);
export const repoIntegrateRequestSchema = z.strictObject({
  repositoryId: idSchema,
  baselineCommit: commitIdSchema.optional(),
  candidates: items(commitSchema).min(2),
});
export const repoIntegrateResultSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('integrated'),
    candidate: commitSchema,
    taskId: idSchema.optional(),
  }),
  z.strictObject({
    kind: z.literal('conflict'),
    workspacePath: textSchema.optional(),
    message: textSchema,
    evidence: items(refSchema).optional(),
    taskId: idSchema.optional(),
  }),
  runnerErrorSchema,
]);
export const verificationRequestSchema = z.strictObject({
  candidates: items(commitSchema).min(1),
  scenarios: items(testScenarioSchema).min(1),
  scope: z.enum(['repository', 'bundle']),
  taskId: idSchema.optional(),
  sources: items(commitSchema).min(2).optional(),
});
export const verificationResultSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('verified'), results: items(resultSchema) }),
  runnerErrorSchema,
]);
export const deliveryInspectRequestSchema = archiveConfigSchema.extend({
  candidates: items(commitSchema).min(1),
});
export const deliveryInspectResultSchema = z.discriminatedUnion('kind', [
  deliveryInspectionSchema,
  runnerErrorSchema,
]);

export const authoringRequestSchema = z
  .strictObject({
    kind: z.enum([
      'requirement.doc',
      'technical.doc',
      'test.plan',
      'development.plan',
      'candidate.review.form',
    ]),
    inputs: bindingsSchema,
    documentInstructions: pluginSettingTextSchema.optional(),
    requirementAnalysis: requirementAnalysisContextSchema.optional(),
    technicalAnalysis: technicalAnalysisContextSchema.optional(),
    requirementQualityReview: z
      .strictObject({ markdown: markdownDocumentSchema, rules: requirementQualityRulesSchema })
      .optional(),
  })
  .refine(
    ({ kind, requirementAnalysis }) =>
      requirementAnalysis === undefined || kind === 'requirement.doc',
    '需求研判上下文只能用于需求文档'
  )
  .refine(
    ({ kind, technicalAnalysis }) => technicalAnalysis === undefined || kind === 'technical.doc',
    '技术方案上下文只能用于技术文档'
  )
  .refine(
    ({
      kind,
      requirementAnalysis,
      technicalAnalysis,
      requirementQualityReview,
      documentInstructions,
    }) =>
      requirementQualityReview === undefined ||
      ((kind === 'requirement.doc' || kind === 'technical.doc') &&
        requirementAnalysis === undefined &&
        technicalAnalysis === undefined &&
        documentInstructions === undefined),
    '文档质量验收不可混用资料调研或草稿编写上下文。'
  );
export type DraftKind = z.infer<typeof authoringRequestSchema>['kind'];
export const authoringResultSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('draft'),
    value: jsonSchema,
    origin: z.literal('source-material').optional(),
  }),
  runnerErrorSchema,
]);

const jobCapabilities = [
  { ...AUTHORING_DRAFT, request: authoringRequestSchema, result: authoringResultSchema },
  { ...REPO_TASK, request: repoTaskRequestSchema, result: repoTaskResultSchema },
  {
    ...REPO_TASK_COMMIT,
    request: repoTaskCommitRequestSchema,
    result: repoTaskCommitResultSchema,
  },
  { ...REPO_INTEGRATE, request: repoIntegrateRequestSchema, result: repoIntegrateResultSchema },
  { ...VERIFICATION_RUN, request: verificationRequestSchema, result: verificationResultSchema },
  {
    ...DELIVERY_INSPECT,
    request: deliveryInspectRequestSchema,
    result: deliveryInspectResultSchema,
  },
] as const;
interface JobRequests {
  [AUTHORING_DRAFT.id]: z.input<typeof authoringRequestSchema>;
  [REPO_TASK.id]: z.input<typeof repoTaskRequestSchema>;
  [REPO_TASK_COMMIT.id]: z.input<typeof repoTaskCommitRequestSchema>;
  [REPO_INTEGRATE.id]: z.input<typeof repoIntegrateRequestSchema>;
  [VERIFICATION_RUN.id]: z.input<typeof verificationRequestSchema>;
  [DELIVERY_INSPECT.id]: z.input<typeof deliveryInspectRequestSchema>;
}
export type JobCapabilityId = keyof JobRequests;
export type JobRequest<T extends JobCapabilityId> = JobRequests[T];

export function registerBuiltinSchemas(registry: NodeRegistry): void {
  const schemas: Record<string, z.ZodType> = {
    'requirement.brief': requirementBriefSchema,
    'requirement.doc': requirementDocumentSchema,
    'technical.doc': technicalDocumentSchema,
    'technical.interfaces': interfaceSetSchema,
    'test.plan': testPlanSchema,
    'development.plan': developmentPlanSchema,
    'repo.commit': commitSchema,
    'candidate.set': candidateSetSchema,
    'candidate.review.form': candidateReviewFormSchema,
    'candidate.review': candidateReviewSchema,
    'manual.acceptance.form': acceptanceFormSchema,
    'manual.acceptance': acceptanceSchema,
    'test.report': testReportSchema,
    'delivery.report': deliveryReportSchema,
    'delivery.archive': archiveSchema,
    'workbench.checkpoint': z.record(idSchema, jsonSchema),
    'config.empty': emptyConfigSchema,
    'config.document-authoring': documentAuthoringConfigSchema,
    'config.requirement-analysis': requirementAnalysisConfigSchema,
    'config.technical-analysis': technicalAnalysisConfigSchema,
    'config.repo-task': taskConfigSchema,
    'config.repo-integrate': integrateConfigSchema,
    'config.milestone': milestoneConfigSchema,
    'config.archive': archiveConfigSchema,
    'form.repo-task': taskCommitFormSchema,
  };
  for (const [kind, schema] of Object.entries(schemas))
    registry.registerSchema(schemaRef(kind), schema);
  registry.registerService(ARTIFACT_READ);
  registry.registerService(ARTIFACT_PUBLISH);
  for (const capability of jobCapabilities) registry.registerService(capability);
}
