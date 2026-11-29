import { nativePathIdentityKey, parseNativeAbsolute } from '@ply/core/primitives/path/api';
import { z } from 'zod';
import {
  requirementDefinitionSchema,
  workflowExecutionSchema as executionSchema,
  workflowNodeSchema,
  workflowStepSchema as stepSchema,
} from '@core/primitives/requirements/api/definition';

const id = z.string().trim().min(1).max(255);
const title = z.string().trim().min(1).max(500);
const text = z.string().trim().min(1).max(128_000);
export type AgentExecution = z.infer<typeof executionSchema>;
export const defaultExecution = (): AgentExecution => ({
  provider: 'codex',
  model: { key: 'model', value: 'gpt-6.2-sol' },
  effort: { key: 'reasoning_effort', value: 'medium' },
});
export function executionOptions(profile: AgentExecution): Record<string, string> {
  return Object.fromEntries(
    [profile.model, profile.effort].flatMap((o) => (o ? [[o.key, o.value]] : []))
  );
}
const roleSchema = z.object({
  id,
  name: title,
  prompt: text,
  write: z.boolean(),
  execution: executionSchema.optional(),
});
const templateSchema = z.object({
  id,
  name: title,
  description: z.string().max(8_000),
  branchPrefix: z
    .string()
    .min(1)
    .max(20)
    .regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/)
    .optional(),
  steps: z.array(stepSchema).min(1).max(256),
});
const nodeSchema = workflowNodeSchema.extend({
  execution: executionSchema.default(defaultExecution),
});
const worktreePath = z
  .string()
  .refine((path) => parseNativeAbsolute(path).success, '工作树路径无效');
const planBase = z.object({
  id,
  workspaceId: id.optional(),
  worktreePath: worktreePath.optional(),
  worktreeBranch: z.string().min(1).max(4096).optional(),
  title,
  requirement: text,
});
export const workflowPlanSchema = planBase.extend({
  origin: z.undefined().optional(),
  taskId: id,
  templateId: id,
  intakeId: z.uuid().optional(),
  nodes: z.array(nodeSchema).min(1).max(256),
});
export const EMPTY_WORKFLOW_ID = 'discovered-empty';
const discoveredPlan = planBase.extend({
  origin: z.literal('discovered'),
  intakeId: z.undefined().optional(),
  worktreePath,
  taskId: id.nullable(),
  templateId: z.literal(EMPTY_WORKFLOW_ID),
  nodes: z.array(nodeSchema).length(0),
});
const planSchema = z.union([workflowPlanSchema, discoveredPlan]);
export const requirementIntakeJobSchema = z.object({
  id: z.uuid(),
  title,
  requirement: text,
  templateId: id,
  workspaceId: id.optional(),
  execution: executionSchema,
  status: z.enum(['running', 'failed', 'completed']),
  phase: z.enum(['analysis', 'provision']).optional(),
  result: z.object({ title, branch: z.string().min(1).max(255) }).optional(),
  error: z.string().max(2048).optional(),
  planId: id.optional(),
});
export type RequirementIntakeJob = z.infer<typeof requirementIntakeJobSchema>;
export const orchestrationStateSchema = z.object({
  version: z.literal(1),
  execution: executionSchema.default(defaultExecution),
  roles: z.array(roleSchema).min(1).max(256),
  templates: z.array(templateSchema).min(1).max(256),
  plans: z.array(planSchema),
  intakes: z.array(requirementIntakeJobSchema).optional(),
});
export type AgentRole = z.infer<typeof roleSchema>;
export type WorkflowStep = z.infer<typeof stepSchema>;
export type WorkflowTemplate = z.infer<typeof templateSchema>;
export type PlanNode = z.infer<typeof nodeSchema>;
export type WorktreePlan = z.infer<typeof planSchema>;
export type OrchestrationState = z.infer<typeof orchestrationStateSchema>;

/** An app-wide requirement has project and source-branch identity, not a task or checkout. */
export const projectRequirementSchema = requirementDefinitionSchema
  .omit({ version: true })
  .extend({ id, projectId: id });
export const projectRequirementNodeSchema = projectRequirementSchema.shape.nodes.element;
export type ProjectRequirement = z.infer<typeof projectRequirementSchema>;
export type ProjectRequirementNode = z.infer<typeof projectRequirementNodeSchema>;
export const projectRequirementsStateSchema = orchestrationStateSchema.extend({
  plans: z.array(projectRequirementSchema),
});
export type ProjectRequirementsState = z.infer<typeof projectRequirementsStateSchema>;

export function requirementBranchPrefix(
  template: Pick<WorkflowTemplate, 'id' | 'branchPrefix'>
): string {
  if (template.branchPrefix) return template.branchPrefix;
  switch (template.id) {
    case 'idea':
      return 'feat';
    case 'document':
      return 'spec';
    case 'bug':
      return 'fix';
    default:
      return 'task';
  }
}

function unique(ids: string[], label: string) {
  if (new Set(ids).size !== ids.length) throw new Error(label + '不能重复');
}

export function validateGraph(steps: WorkflowStep[]): void {
  unique(
    steps.map((step) => step.id),
    '节点 ID'
  );
  const index = new Map(steps.map((step) => [step.id, step]));
  const seen = new Set<string>();
  const active = new Set<string>();
  function visit(key: string) {
    if (active.has(key)) throw new Error('编排中存在循环依赖');
    if (seen.has(key)) return;
    const step = index.get(key);
    if (!step) throw new Error('找不到前置节点：' + key);
    unique(step.deps, '前置依赖');
    active.add(key);
    step.deps.forEach(visit);
    active.delete(key);
    seen.add(key);
  }
  steps.forEach((step) => visit(step.id));
}

/** Unknown registry IDs are never equated with known IDs by path (paths can be reused).
 * The authoritative inventory upgrades these weaker bindings before enforcing 1:1.
 */
function attachedTreeKey(plan: WorktreePlan): string {
  if (plan.workspaceId) return 'id:' + plan.workspaceId;
  if (plan.worktreePath) return 'path:' + nativePathIdentityKey(plan.worktreePath);
  return 'task:' + plan.taskId;
}

/** Keep an active attempt addressable; otherwise prefer the first formal requirement. */
export function canonicalRequirement(plans: readonly WorktreePlan[]): WorktreePlan {
  const running = plans.filter((p) => p.nodes.some((n) => n.status === 'running'));
  if (running.length > 1) throw new Error('同一工作树存在多个执行中的需求，不能自动合并');
  const chosen = running[0] ?? plans.find((p) => p.origin !== 'discovered') ?? plans[0];
  if (!chosen) throw new Error('找不到工作树需求');
  return chosen;
}

function oneRequirementPerTree(plans: WorktreePlan[], discardDuplicates: boolean): WorktreePlan[] {
  const grouped = new Map<string, WorktreePlan[]>();
  for (const plan of plans) {
    const key = attachedTreeKey(plan);
    const group = grouped.get(key);
    if (group) {
      if (!discardDuplicates) throw new Error('同一工作树只能挂载一个需求');
      group.push(plan);
    } else {
      grouped.set(key, [plan]);
    }
  }
  return [...grouped.values()].map(canonicalRequirement);
}

/** Validate both the serialized shape and the workflow invariants before persisting/dispatching. */
export function validateState(input: unknown, discardDuplicates = false): OrchestrationState {
  const state = orchestrationStateSchema.parse(input);
  unique(
    state.roles.map((r) => r.id),
    '角色 ID'
  );
  unique(
    state.templates.map((t) => t.id),
    '模板 ID'
  );
  unique(
    state.plans.map((p) => p.id),
    '计划 ID'
  );
  state.plans = oneRequirementPerTree(state.plans, discardDuplicates);
  const roles = new Set(state.roles.map((role) => role.id));
  for (const template of state.templates) {
    validateGraph(template.steps);
    if (template.steps.some((s) => !roles.has(s.roleId))) throw new Error('模板引用了不存在的角色');
  }
  // A role prompt does not enforce read-only access in a provider process.
  const occupiedTasks = new Set<string>();
  for (const plan of state.plans) {
    if (plan.origin === 'discovered') continue;
    validateGraph(plan.nodes);
    for (const node of plan.nodes) {
      if (node.status !== 'running') continue;
      if (!node.attemptId) throw new Error('执行中的节点必须有执行批次');
      if (occupiedTasks.has(plan.taskId)) throw new Error('同一工作树已有节点在执行');
      occupiedTasks.add(plan.taskId);
    }
  }
  return state;
}

export function createDefaultState(): OrchestrationState {
  const roles: AgentRole[] = [
    {
      id: 'analysis',
      name: '需求分析',
      write: false,
      prompt: '只读分析用户需求，整理目标、约束、非目标、验收条件和待确认问题。',
    },
    {
      id: 'design',
      name: '技术方案设计',
      write: false,
      prompt:
        '结合仓库已有实现和上游材料，给出技术方案、变更边界、依赖、风险和验证步骤，不修改文件。',
    },
    {
      id: 'dev',
      name: '开发任务',
      write: true,
      prompt:
        '按已接受的需求和技术方案开发，仅修改当前工作树所需文件，保留用户既有改动，补充相关测试并总结变更。',
    },
    {
      id: 'review',
      name: '审查任务',
      write: false,
      prompt: '只读审查本次改动，按严重度说明具体文件、问题及验收结论，不修改实现。',
    },
    {
      id: 'test',
      name: '测试任务',
      write: false,
      prompt: '根据验收条件运行适当的已有测试，报告通过项、失败项和阻塞，不编辑源码或测试文件。',
    },
    {
      id: 'release',
      name: '发布任务',
      write: false,
      prompt:
        '核对候选版本的审查和测试结论，生成发布清单与回滚建议。只准备，不推送、不打标签、不部署。',
    },
  ];
  const step = (id: string, title: string, roleId: string, ...deps: string[]): WorkflowStep => ({
    id,
    title,
    roleId,
    deps,
  });
  const tail = () => [
    step('develop', '实现需求', 'dev', 'design'),
    step('review', '审查改动', 'review', 'develop'),
    step('test', '验证验收用例', 'test', 'develop'),
    step('release', '准备发布清单', 'release', 'review', 'test'),
  ];
  return {
    version: 1,
    execution: defaultExecution(),
    roles,
    plans: [],
    templates: [
      {
        id: 'idea',
        name: '从想法开始',
        description: '从目标梳理、方案设计，到开发、审查、测试和发布准备。',
        steps: [
          step('analysis', '明确目标与验收条件', 'analysis'),
          step('design', '设计技术方案', 'design', 'analysis'),
          ...tail(),
        ],
      },
      {
        id: 'document',
        name: '从需求文档开始',
        description: '根据已有需求文档提炼约束与验收清单，再设计与交付。',
        steps: [
          step('analysis', '解读需求文档', 'analysis'),
          step('design', '评估影响并设计实现', 'design', 'analysis'),
          ...tail(),
        ],
      },
      {
        id: 'bug',
        name: 'Bug 修复',
        description: '从复现和定位开始，完成修复、审查和回归验证。',
        steps: [
          step('diagnose', '复现并定位问题', 'analysis'),
          step('fix', '修复缺陷', 'dev', 'diagnose'),
          step('review', '审查修复范围', 'review', 'fix'),
          step('regression', '回归验证', 'test', 'fix'),
        ],
      },
    ],
  };
}

type WorkflowSettings = Pick<OrchestrationState, 'roles' | 'templates' | 'execution'>;

function createPlanNodes(state: WorkflowSettings, templateId: string): PlanNode[] {
  const template = state.templates.find((t) => t.id === templateId);
  if (!template) throw new Error('编排模板不存在');
  validateGraph(template.steps);
  return template.steps.map((step) => {
    const role = state.roles.find((r) => r.id === step.roleId);
    if (!role) throw new Error('角色不存在：' + step.roleId);
    return {
      ...step,
      deps: [...step.deps],
      execution: role.execution ?? state.execution,
      prompt: role.prompt,
      write: role.write,
      status: 'pending' as const,
      attemptId: null,
      conversationId: null,
    };
  });
}

export function createPlan(
  state: OrchestrationState,
  input: Omit<z.infer<typeof workflowPlanSchema>, 'nodes' | 'origin'>
): z.infer<typeof workflowPlanSchema> {
  return workflowPlanSchema.parse({ ...input, nodes: createPlanNodes(state, input.templateId) });
}

export function createProjectRequirement(
  state: WorkflowSettings,
  input: Omit<ProjectRequirement, 'nodes'>
): ProjectRequirement {
  return projectRequirementSchema.parse({
    ...input,
    nodes: createPlanNodes(state, input.templateId).map((node) => ({ ...node, taskId: null })),
  });
}

export function isReady(plan: { nodes: PlanNode[] }, node: PlanNode): boolean {
  return (
    ['pending', 'paused', 'failed'].includes(node.status) &&
    node.deps.every((id) => plan.nodes.some((n) => n.id === id && n.status === 'completed')) &&
    !plan.nodes.some((n) => n.id !== node.id && n.status === 'running')
  );
}
