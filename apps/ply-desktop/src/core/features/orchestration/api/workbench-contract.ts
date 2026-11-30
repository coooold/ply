import { gitBranchRefSchema } from '@ply/core/runtimes/git/api';
import { procedure } from '@ply/wire/rpc';
import { z } from 'zod';
import {
  isModernRequirementAnalysisVersion,
  REQUIREMENT_QUALITY_VERSION,
  requirementAnalysisManifest,
} from '../plugins/builtin/requirements/manifest';
import type { Template } from './plugins/graph';
import { requirementAnalysisProgressSchema } from './requirement-analysis-progress';
import { activitySchema, cleanupSchema } from './rollback-activity';
import type { WorkflowState, workflowActionsFor } from './workflow-state';

const id = z.string().trim().min(1).max(255);
const revision = z.number().int().nonnegative();
const title = z.string().trim().min(1).max(255);
const goal = z.string().trim().min(1).max(128_000);
const sourceContent = z
  .string()
  .max(128_000)
  .refine((value) => Boolean(value.trim()), '请填写需求内容');
const baselineCommit = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/);
const templateKey = z.object({ id, version: z.number().int().positive() });
const strategy = z.enum(['branch', 'mainline']);
const reference = z.object({
  kind: id,
  schemaVersion: z.number().int().positive(),
  id,
  revision: id,
});
const modulePath = z
  .string()
  .trim()
  .min(1)
  .max(4096)
  .refine(
    (value) =>
      !value.includes('\0') &&
      !value.split(/[\\/]/).some((part) => !part || part === '..' || part === '.'),
    '服务模块必须是仓内的相对目录'
  );
const binding = z.object({
  projectId: id,
  repositoryId: z.string(),
  baselineCommit: z.string(),
  integrationBranch: z.string(),
  targetBranch: id.optional(),
  modules: z.array(modulePath).optional(),
});
const requirementStatus = z.enum(['not-started', 'in-progress', 'archived']);
export type WorkbenchRequirementStatus = z.infer<typeof requirementStatus>;

const summary = z.object({
  id,
  title: z.string().min(1).max(500),
  goal,
  projects: z.array(binding),
  mode: z.enum(['legacy', 'workflow']),
  status: requirementStatus,
  stage: z.string(),
  nextAction: z.string(),
  revision,
  strategy: strategy.nullable(),
  template: templateKey.nullable(),
});
export type WorkbenchSummary = z.infer<typeof summary>;
export const nativeTaskSchema = z.object({
  projectId: id,
  taskId: id,
  workspaceId: id,
  conversationId: id.optional(),
});
const detail = summary.extend({
  state: z.custom<WorkflowState>().nullable(),
  availableActions: z.custom<ReturnType<typeof workflowActionsFor>>(),
  nodeTitles: z.record(z.string(), z.string()),
  nativeTaskByNode: z.record(z.string(), nativeTaskSchema),
  requirementAnalysisProgress: requirementAnalysisProgressSchema.optional(),
  rollbackStatus: activitySchema,
  requirementDocumentSaveError: z.string().optional(),
  technicalDocumentSaveError: z.string().optional(),
});
const json = z.json();
const template = templateKey.extend({ title, definition: json });
export type WorkbenchTemplate = z.infer<typeof template>;
export const DEFAULT_WORKBENCH_TEMPLATE_ID = 'ply.delivery';

export function isSimpleWorkbenchTemplate(definition: WorkbenchTemplate['definition']): boolean {
  return (
    definition !== null &&
    typeof definition === 'object' &&
    !Array.isArray(definition) &&
    Object.hasOwn(definition, 'workflow') &&
    definition.workflow === 'simple'
  );
}

/** Detects the modern analysis intake (v2 and newer) by its locked plugin version. */
export function isV2RequirementWorkbenchTemplate(
  definition: WorkbenchTemplate['definition']
): boolean {
  return (
    definition !== null &&
    typeof definition === 'object' &&
    !Array.isArray(definition) &&
    !isSimpleWorkbenchTemplate(definition) &&
    Array.isArray(definition.nodes) &&
    definition.nodes.some(
      (node) =>
        node !== null &&
        typeof node === 'object' &&
        !Array.isArray(node) &&
        node.type === requirementAnalysisManifest.type &&
        typeof node.version === 'string' &&
        isModernRequirementAnalysisVersion(node.version)
    )
  );
}

export function initialRequirementAnalysisNode(template: Pick<Template, 'workflow' | 'nodes'>) {
  if (template.workflow === 'simple') return;
  // Follow the plan's requirement input instead of assuming the built-in node ID.
  const source = template.nodes.find(({ type }) => type === 'ply.development-plan')?.inputs
    .requirements?.[0];
  if (source?.kind !== 'output') return;
  const node = template.nodes.find(({ id }) => id === source.nodeId);
  if (
    node?.type !== requirementAnalysisManifest.type ||
    !isModernRequirementAnalysisVersion(node.version)
  )
    return;
  if (
    node.version === REQUIREMENT_QUALITY_VERSION &&
    (node.deps.length > 0 ||
      Object.values(node.inputs).some((sources) => sources.some(({ kind }) => kind === 'output')))
  )
    return;
  return node;
}

const baselineSelection = z.object({
  projectId: id,
  sourceBranch: gitBranchRefSchema,
  expectedBaselineCommit: baselineCommit.optional(),
});
const prepare = z.object({
  content: sourceContent,
  projects: z.array(baselineSelection).min(1).max(64),
  mode: z.enum(['simple', 'requirement-v2']).optional(),
});
const preparation = z.object({
  title,
  goal,
  content: sourceContent,
  projects: z
    .array(
      z.object({ projectId: id, integrationBranch: id, expectedBaselineCommit: baselineCommit })
    )
    .min(1)
    .max(64),
});
export type WorkbenchPrepare = z.infer<typeof prepare>;
export type WorkbenchPreparation = z.infer<typeof preparation>;

const create = z.object({
  id: z.uuid(),
  title,
  goal,
  content: sourceContent.optional(),
  strategy,
  template: templateKey,
  startRequirementAnalysis: z.literal(true).optional(),
  projects: z
    .array(
      baselineSelection.extend({
        integrationBranch: id,
        targetBranch: id.optional(),
        modules: z.array(modulePath).max(128).optional(),
      })
    )
    .min(1)
    .max(64),
});
export type WorkbenchCreate = z.infer<typeof create>;
const node = z.object({ nodeId: id });
const rollback = node.extend({ toDeliveryId: id.nullable() });
const action = z.discriminatedUnion('kind', [
  node.extend({ kind: z.literal('start') }),
  node.extend({ kind: z.literal('cancel'), attemptId: id }),
  node.extend({ kind: z.literal('interrupt-requirement-analysis'), attemptId: id, requestId: id }),
  node.extend({ kind: z.literal('finish-requirement-analysis'), attemptId: id, requestId: id }),
  node.extend({ kind: z.literal('reuse'), reason: z.string().trim().min(1).max(8000) }),
  node.extend({ kind: z.literal('revise'), reason: z.string().trim().min(1).max(8000) }),
  node.extend({
    kind: z.literal('resume'),
    attemptId: id,
    requestId: id,
    eventId: id,
    value: json,
  }),
  rollback.extend({ kind: z.literal('rollback'), revision }),
  z.object({ kind: z.literal('recover') }),
  z.object({ kind: z.literal('retry-cleanup') }),
  z.object({
    kind: z.literal('record-revert'),
    repositoryId: id,
    deliveryId: id,
    mergedCommit: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
    revertCommit: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
    note: z.string().trim().min(1).max(8000),
  }),
  z.object({
    kind: z.literal('decide'),
    items: z
      .array(node.extend({ deliveryId: id, candidate: reference.optional() }))
      .min(1)
      .max(256),
    decision: z.enum(['accept', 'return']),
    note: z.string().trim().max(8000),
  }),
]);
export type WorkbenchAction = z.infer<typeof action>;
export type WorkbenchDetail = z.infer<typeof detail>;

export const workbenchProcedures = {
  workbenchPrepare: procedure({ input: prepare, output: preparation, callTimeoutMs: 0 }),
  workbenchCreate: procedure({ input: create, output: summary }),
  workbenchList: procedure({
    input: z.object({ projectId: id.optional() }),
    output: z.array(summary),
  }),
  workbenchGet: procedure({ input: z.object({ id }), output: detail }),
  workbenchUpdate: procedure({ input: z.object({ id, revision, title, goal }), output: detail }),
  workbenchDelete: procedure({
    input: z.object({ id, deleteWorktrees: z.boolean() }),
    output: z.void(),
    callTimeoutMs: 0,
  }),
  workbenchTemplates: procedure({ input: z.object({}), output: z.array(template) }),
  workbenchPublishTemplate: procedure({
    input: z.object({ id, title, definition: json, expectedVersion: revision }),
    output: template,
  }),
  workbenchAct: procedure({ input: z.object({ id, action }), output: detail, callTimeoutMs: 0 }),
  workbenchHistory: procedure({
    input: z.object({
      requirementId: id,
      attemptId: id,
      before: z.number().int().nonnegative().optional(),
    }),
    output: z.object({
      kind: z.enum(['available', 'unavailable']),
      messages: z.array(
        z.object({ id: z.string(), role: z.enum(['user', 'assistant']), text: z.string() })
      ),
      nextBefore: z.number().int().nullable(),
      truncated: z.boolean(),
    }),
  }),
  workbenchExport: procedure({ input: z.object({ id }), output: z.string() }),
  workbenchPreview: procedure({
    input: rollback.extend({ id }),
    output: z.object({
      revision,
      nodes: z.array(id),
      worktrees: z.array(z.string()),
      cleanup: z.array(cleanupSchema),
    }),
  }),
};
