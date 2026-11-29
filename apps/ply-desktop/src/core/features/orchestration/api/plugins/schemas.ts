import { z } from 'zod';
import {
  ARTIFACT_READ,
  ARTIFACT_PUBLISH,
  AUTHORING_DRAFT,
  DELIVERY_INSPECT,
  REPO_INTEGRATE,
  REPO_TASK,
  VERIFICATION_RUN,
} from './capabilities';
import { bindingsSchema, idSchema, jsonSchema, refSchema, schemaRef, textSchema } from './protocol';
import type { NodeRegistry } from './registry';

const items = <T extends z.ZodType>(item: T) => z.array(item).max(256);
const ids = items(idSchema);
const texts = items(textSchema);
const titleSchema = z.string().trim().min(1).max(500);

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
  content: textSchema.optional(),
  repositories: items(
    z.strictObject({ repositoryId: idSchema, baselineCommit: commitIdSchema })
  ).min(1),
});
export const requirementDocumentSchema = z.strictObject({
  title: titleSchema,
  goals: texts.min(1),
  successCriteria: texts.min(1),
  outOfScope: texts,
  questions: texts,
});
const interfaceSchema = z.strictObject({ id: idSchema, title: idSchema, contract: textSchema });
export const technicalDocumentSchema = z.strictObject({
  summary: textSchema,
  modules: items(
    z.strictObject({ repositoryId: idSchema, path: repoPath, description: textSchema })
  ).min(1),
  interfaces: items(interfaceSchema),
  questions: texts,
});
export const interfaceSetSchema = z.strictObject({ interfaces: items(interfaceSchema) });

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
export const testPlanSchema = z.strictObject({ scenarios: items(testScenarioSchema).min(1) });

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
export const legacyConfigSchema = z.strictObject({
  title: idSchema,
  prompt: textSchema,
  write: z.boolean(),
  execution: jsonSchema,
});
export const legacyRecordSchema = z.strictObject({ output: textSchema });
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

export const authoringRequestSchema = z.strictObject({
  kind: z.enum([
    'requirement.doc',
    'technical.doc',
    'test.plan',
    'development.plan',
    'candidate.review.form',
  ]),
  inputs: bindingsSchema,
});
export type DraftKind = z.infer<typeof authoringRequestSchema>['kind'];
export const authoringResultSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('draft'), value: jsonSchema }),
  runnerErrorSchema,
]);

const jobCapabilities = [
  { ...AUTHORING_DRAFT, request: authoringRequestSchema, result: authoringResultSchema },
  { ...REPO_TASK, request: repoTaskRequestSchema, result: repoTaskResultSchema },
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
    'config.repo-task': taskConfigSchema,
    'config.repo-integrate': integrateConfigSchema,
    'config.milestone': milestoneConfigSchema,
    'config.archive': archiveConfigSchema,
    'form.repo-task': taskCommitFormSchema,
    'config.legacy': legacyConfigSchema,
    'legacy.record': legacyRecordSchema,
  };
  for (const [kind, schema] of Object.entries(schemas))
    registry.registerSchema(schemaRef(kind), schema);
  registry.registerService(ARTIFACT_READ);
  registry.registerService(ARTIFACT_PUBLISH);
  for (const capability of jobCapabilities) registry.registerService(capability);
}
