import { z } from 'zod';
import { mergePluginSettings, pluginTextSettingsSchema } from './plugin-settings';
import {
  type Port,
  type Ref,
  PluginError,
  idSchema,
  jsonSchema,
  refSchema,
  sameSchema,
  schemaRef,
} from './protocol';
import { type NodeRegistry, portMinimum } from './registry';
import { developmentPlanSchema, gateSchema } from './schemas';
import { validateSimpleTemplate } from './simple-workflow';

const graphIdSchema = idSchema;
const inputSourceSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('artifact'), ref: refSchema }),
  z.strictObject({ kind: z.literal('output'), nodeId: graphIdSchema, port: idSchema }),
  z.strictObject({ kind: z.literal('intake') }),
]);
export type InputSource = z.infer<typeof inputSourceSchema>;
export const templateNodeSchema = z.strictObject({
  id: graphIdSchema,
  type: idSchema,
  version: idSchema,
  config: jsonSchema,
  scope: z.strictObject({
    milestoneId: graphIdSchema.optional(),
    repositoryId: idSchema.optional(),
    repositoryIds: z.array(idSchema).max(256).optional(),
  }),
  deps: z.array(z.strictObject({ nodeId: graphIdSchema, gate: gateSchema })).max(256),
  inputs: z.record(idSchema, z.array(inputSourceSchema).max(256)),
});
export type TemplateNode = z.infer<typeof templateNodeSchema>;
export const templateSchema = z.strictObject({
  id: graphIdSchema,
  version: idSchema,
  title: idSchema,
  nodes: z.array(templateNodeSchema).min(1).max(2048),
  workflow: z.literal('simple').optional(),
  developmentPlugins: z.record(idSchema, idSchema).optional(),
  deliveryStrategy: z.enum(['independent', 'merge-main']).optional(),
});
export type Template = z.infer<typeof templateSchema>;
export const lockedTemplateSchema = templateSchema.extend({
  protocol: z.literal(1),
  developmentPluginSettings: pluginTextSettingsSchema.optional(),
});
export type LockedTemplate = z.infer<typeof lockedTemplateSchema>;

function differentScope(message: string): never {
  throw new PluginError('SCOPE_DENIED', message);
}

export function bindRequirement<T extends Template>(template: T, intake: Ref): T {
  if (!sameSchema(intake, schemaRef('requirement.brief'))) {
    throw new PluginError('INVALID_BINDING', '需求入口必须绑定需求简报');
  }
  const instance = structuredClone(template);
  for (const node of instance.nodes) {
    for (const [port, sources] of Object.entries(node.inputs)) {
      node.inputs[port] = sources.map((source) =>
        source.kind === 'intake' ? { kind: 'artifact', ref: { ...intake } } : source
      );
    }
  }
  return instance;
}

/** Validate control and data edges of a workflow without depending on legacy project plans. */
function validateGraph(nodes: ReadonlyArray<{ id: string; deps: string[] }>): void {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  if (byId.size !== nodes.length) throw new PluginError('INVALID_GRAPH', '节点 ID 不能重复');
  const visited = new Set<string>();
  const visiting = new Set<string>();
  function visit(id: string) {
    if (visiting.has(id)) throw new PluginError('INVALID_GRAPH', '编排中存在循环依赖');
    if (visited.has(id)) return;
    const node = byId.get(id);
    if (!node) throw new PluginError('INVALID_GRAPH', '找不到前置节点：' + id);
    visiting.add(id);
    node.deps.forEach(visit);
    visiting.delete(id);
    visited.add(id);
  }
  nodes.forEach(({ id }) => visit(id));
}

export function lockTemplate(
  registry: NodeRegistry,
  template: Template | LockedTemplate,
  repositoryIds?: readonly string[]
): LockedTemplate {
  const parsed =
    'protocol' in template
      ? lockedTemplateSchema.parse(template)
      : lockedTemplateSchema.parse({ ...template, protocol: 1 });
  const byId = new Map(parsed.nodes.map((node) => [node.id, node]));
  // Ordered-only dependencies never become consumed references. Input edges do
  // participate in cycle detection, even if omitted from the explicit gates.
  validateGraph(
    parsed.nodes.map((node) => {
      const explicit = node.deps.map((dep) => dep.nodeId);
      if (new Set(explicit).size !== explicit.length) {
        throw new PluginError('INVALID_GRAPH', '前置依赖不能重复：' + node.id);
      }
      const implicit = Object.values(node.inputs)
        .flat()
        .flatMap((source) => (source.kind === 'output' ? [source.nodeId] : []));
      return {
        id: node.id,
        deps: [...new Set([...explicit, ...implicit])],
      };
    })
  );
  const manifests = new Map(
    parsed.nodes.map((node) => [node.id, registry.require(node.type, node.version).manifest])
  );
  for (const node of parsed.nodes) {
    const manifest = registry.require(node.type, node.version).manifest;
    const { repositoryId, milestoneId } = node.scope;
    const scoped = node.scope.repositoryIds;
    if (
      (manifest.scope === 'repository' && !repositoryId) ||
      (manifest.scope === 'milestone' && (!milestoneId || repositoryId)) ||
      (manifest.scope === 'requirement' && (milestoneId || repositoryId))
    ) {
      differentScope('节点与插件作用域不匹配：' + node.id);
    }
    if (scoped && (scoped.length === 0 || new Set(scoped).size !== scoped.length)) {
      differentScope('节点的仓库范围为空或重复：' + node.id);
    }
    if (repositoryId && scoped && (scoped.length !== 1 || !scoped.includes(repositoryId))) {
      differentScope('单仓节点不能包含其他仓库：' + node.id);
    }
    if (
      repositoryIds &&
      [...(scoped ?? []), ...(repositoryId ? [repositoryId] : [])].some(
        (id) => !repositoryIds.includes(id)
      )
    ) {
      differentScope('节点使用了未参与需求的仓库：' + node.id);
    }
    node.config = registry.parse(manifest.configSchema, node.config);
    for (const dep of node.deps) {
      if (dep.gate === 'accepted' && manifests.get(dep.nodeId)?.decision !== 'owner') {
        throw new PluginError('INVALID_GRAPH', '前置节点不提供签收：' + dep.nodeId);
      }
    }
    for (const name of Object.keys(node.inputs)) {
      if (!manifest.inputs.some((port) => port.name === name)) {
        throw new PluginError('INVALID_BINDING', '找不到输入端口：' + name);
      }
    }
    for (const target of manifest.inputs) {
      const sources = Object.hasOwn(node.inputs, target.name) ? node.inputs[target.name] : [];
      const signatures = new Set<string>();
      let minimum = 0;
      let maximum = 0;
      for (const source of sources) {
        const signature =
          source.kind === 'artifact'
            ? JSON.stringify([source.kind, source.ref.id, source.ref.revision])
            : source.kind === 'output'
              ? JSON.stringify([source.kind, source.nodeId, source.port])
              : source.kind;
        if (signatures.has(signature)) {
          throw new PluginError('INVALID_BINDING', '端口存在重复来源：' + target.name);
        }
        signatures.add(signature);
        let sourcePort: Pick<Port, 'kind' | 'schemaVersion' | 'count' | 'minimum'>;
        if (source.kind === 'output') {
          const upstream = byId.get(source.nodeId);
          const port = manifests
            .get(source.nodeId)
            ?.outputs.find((item) => item.name === source.port);
          if (!port) throw new PluginError('INVALID_BINDING', '找不到输出端口：' + source.port);
          if (
            target.kind === 'repo.commit' &&
            node.type === 'ply.repo-integrate' &&
            upstream?.scope.repositoryId &&
            upstream.scope.repositoryId !== repositoryId
          ) {
            differentScope('同仓整合不能绑定其他仓库的提交：' + node.id);
          }
          // Generated execution nodes already depend on the approved plan or milestone.
          if (
            (node.type === 'ply.test-design' || node.type === 'ply.development-plan') &&
            upstream?.type === 'ply.technical-design' &&
            manifests.get(upstream.id)?.decision === 'owner' &&
            !node.deps.some(({ nodeId, gate }) => nodeId === upstream.id && gate === 'accepted')
          ) {
            throw new PluginError('INVALID_PLAN', '技术文档须经负责人签收后才能用于后续阶段');
          }
          sourcePort = port;
        } else {
          sourcePort = {
            ...(source.kind === 'artifact' ? source.ref : schemaRef('requirement.brief')),
            count: 'one',
          };
        }
        if (!sameSchema(target, sourcePort)) {
          throw new PluginError('INVALID_BINDING', '端口种类或结构版本不匹配：' + target.name);
        }
        minimum += portMinimum(sourcePort);
        maximum += sourcePort.count === 'many' ? Infinity : 1;
      }
      if (minimum < portMinimum(target) || (target.count !== 'many' && maximum > 1)) {
        throw new PluginError('INVALID_BINDING', '端口绑定数量不匹配：' + target.name);
      }
    }
  }
  for (const [type, version] of Object.entries(parsed.developmentPlugins ?? {})) {
    registry.require(type, version);
  }
  return parsed;
}

export const generatedPluginTypes = [
  'ply.repo-task',
  'ply.repo-integrate',
  'ply.bundle-verify',
  'ply.milestone-gate',
  'ply.candidate-review',
  'ply.manual-acceptance',
  'ply.archive',
] as const;

export function validateInitialTemplate(registry: NodeRegistry, input: Template): LockedTemplate {
  const template = lockTemplate(registry, input);
  if (template.workflow === 'simple') {
    validateSimpleTemplate(template);
    return template;
  }
  const generated = new Set<string>(generatedPluginTypes);
  if (template.nodes.some((node) => generated.has(node.type))) {
    throw new PluginError('INVALID_PLAN', '开发和验收节点由已批准的开发计划生成，不能预先编排');
  }
  const planNodes = template.nodes.filter((node) => node.type === 'ply.development-plan');
  if (planNodes.length !== 1) {
    throw new PluginError('INVALID_PLAN', '模板必须包含一个开发计划节点');
  }
  const plan = planNodes[0];
  function source(node: TemplateNode, inputName: string, type: string, outputName: string) {
    const [item] = node.inputs[inputName] ?? [];
    const upstream = item?.kind === 'output' && template.nodes.find(({ id }) => item.nodeId === id);
    if (!upstream || upstream.type !== type || item.kind !== 'output' || item.port !== outputName) {
      throw new PluginError('INVALID_PLAN', '模板缺少约定的阶段连线：' + inputName);
    }
    return upstream;
  }
  const requirements = source(plan, 'requirements', 'ply.requirements', 'document');
  const technical = source(plan, 'technical', 'ply.technical-design', 'document');
  const tests = source(plan, 'scenarios', 'ply.test-design', 'plan');
  const interfaces = source(plan, 'interfaces', 'ply.technical-design', 'interfaces');
  if (
    requirements.inputs.brief?.[0]?.kind !== 'intake' ||
    interfaces.id !== technical.id ||
    source(technical, 'requirements', 'ply.requirements', 'document').id !== requirements.id ||
    source(tests, 'requirements', 'ply.requirements', 'document').id !== requirements.id ||
    source(tests, 'technical', 'ply.technical-design', 'document').id !== technical.id
  ) {
    throw new PluginError('INVALID_PLAN', '模板必须从需求入口绑定同一套文档、接口和测试计划');
  }
  const requirementNeedsOwner =
    registry.require(requirements.type, requirements.version).manifest.decision === 'owner';
  if (
    registry.require(technical.type, technical.version).manifest.decision === 'owner' &&
    !requirementNeedsOwner
  ) {
    throw new PluginError('INVALID_PLAN', '新版技术方案必须使用支持负责人签收的需求分析节点');
  }
  if (
    requirementNeedsOwner &&
    [technical, tests, plan].some(
      ({ deps }) =>
        !deps.some(({ nodeId, gate }) => nodeId === requirements.id && gate === 'accepted')
    )
  ) {
    throw new PluginError('INVALID_PLAN', '需求文档须经验收后才能进入方案和开发计划');
  }
  for (const type of generatedPluginTypes) {
    const version = template.developmentPlugins?.[type];
    if (!version) throw new PluginError('MISSING_PLUGIN', '模板缺少开发插件版本：' + type);
    const { manifest } = registry.require(type, version);
    // These nodes also have simplified variants. Merely resolving the version
    // is not enough: the full plan compiler always connects these ports.
    const requiredPorts =
      type === 'ply.repo-task'
        ? ['scenarios', 'interfaces', 'upstream', 'base']
        : type === 'ply.manual-acceptance'
          ? ['bundle', 'review', 'scenarios']
          : [];
    if (requiredPorts.some((name) => !manifest.inputs.some((port) => port.name === name))) {
      throw new PluginError('INVALID_PLAN', '完整流程不能使用简化流程的节点版本：' + type);
    }
  }
  return template;
}

const output = (nodeId: string, port: string): InputSource => ({ kind: 'output', nodeId, port });

/** Compiles the approved draft, never the latest global template. */
export function buildPlanGraph(
  registry: NodeRegistry,
  template: Template | LockedTemplate,
  planNodeId: string,
  rawPlan: unknown,
  repositoryIds: string[]
): TemplateNode[] {
  const plan = developmentPlanSchema.parse(rawPlan);
  const planNode = template.nodes.find(({ id }) => id === planNodeId);
  if (!planNode || planNode.type !== 'ply.development-plan') {
    throw new PluginError('INVALID_PLAN', '找不到开发计划节点');
  }
  const scenarios = planNode.inputs.scenarios;
  const interfaces = planNode.inputs.interfaces;
  if (!scenarios || !interfaces) {
    throw new PluginError('INVALID_PLAN', '开发计划缺少已绑定的测试方案或技术约定');
  }
  const planGate = { nodeId: planNodeId, gate: 'accepted' } as const;
  const generated: TemplateNode[] = [];
  const tasks = plan.milestones.flatMap((milestone, index) =>
    milestone.tasks.map((task) => ({ milestone, task, index }))
  );
  const byTask = new Map(tasks.map((entry) => [entry.task.id, entry]));
  if (
    byTask.size !== tasks.length ||
    new Set(plan.milestones.map((m) => m.id)).size !== plan.milestones.length
  ) {
    throw new PluginError('INVALID_PLAN', '里程碑和开发任务的 ID 不能重复');
  }
  if (repositoryIds.some((id) => !tasks.some(({ task }) => task.repositoryId === id))) {
    throw new PluginError('INVALID_PLAN', '每个参与仓库至少需要一个开发任务');
  }
  const taskNodeId = (id: string) => `${planNodeId}:task:${id}`;
  const milestoneNodeId = (id: string) => `${planNodeId}:milestone:${id}`;
  const versionFor = (type: string): string => {
    const version = template.developmentPlugins?.[type];
    if (!version)
      throw new PluginError('MISSING_PLUGIN', '已锁定模板没有声明开发插件版本：' + type);
    return version;
  };
  const add = (type: string, node: Omit<TemplateNode, 'type' | 'version'>): TemplateNode => {
    const settings =
      'protocol' in template ? template.developmentPluginSettings?.[type] : undefined;
    const result = {
      ...node,
      type,
      version: versionFor(type),
      config: mergePluginSettings(node.config, settings),
    };
    generated.push(result);
    return result;
  };
  let previous: TemplateNode | undefined;
  const carryCandidates = new Map<string, InputSource>();
  const carryReports = new Map<string, InputSource>();
  for (const [index, milestone] of plan.milestones.entries()) {
    const id = milestoneNodeId(milestone.id);
    const repositoryScope = [...new Set(milestone.tasks.map((task) => task.repositoryId))];
    for (const task of milestone.tasks) {
      const { goal, modulePaths, baselineCommit } = task;
      const deps: TemplateNode['deps'] = [planGate];
      if (previous) deps.push({ nodeId: previous.id, gate: 'accepted' });
      const verifyUpstream = (taskId: string) => {
        const upstream = byTask.get(taskId);
        if (!upstream || upstream.index > index || taskId === task.id) {
          throw new PluginError(
            'INVALID_PLAN',
            '任务依赖了自己、后续里程碑或不存在的任务：' + taskId
          );
        }
      };
      for (const dep of task.dependencies ?? []) {
        verifyUpstream(dep.taskId);
        deps.push({ nodeId: taskNodeId(dep.taskId), gate: dep.gate });
      }
      for (const consumed of task.consumes ?? []) verifyUpstream(consumed);
      const base = carryCandidates.get(task.repositoryId);
      if (base && baselineCommit) {
        throw new PluginError('INVALID_PLAN', '后续里程碑必须从该仓签收版本开始：' + task.id);
      }
      add('ply.repo-task', {
        id: taskNodeId(task.id),
        config: { goal, modulePaths, ...(baselineCommit ? { baselineCommit } : {}) },
        scope: { milestoneId: milestone.id, repositoryId: task.repositoryId },
        deps,
        inputs: {
          scenarios,
          interfaces: task.consumesInterfaces === false ? [] : interfaces,
          upstream: (task.consumes ?? []).map((taskId) => output(taskNodeId(taskId), 'commit')),
          base: base ? [base] : [],
        },
      });
    }
    for (const [ordinal, repositoryId] of repositoryScope.entries()) {
      const inRepo = milestone.tasks.filter((task) => task.repositoryId === repositoryId);
      const sources = inRepo.map((task) => output(taskNodeId(task.id), 'commit'));
      const base = carryCandidates.get(repositoryId);
      if (sources.length === 1) {
        carryCandidates.set(repositoryId, sources[0]);
        carryReports.set(repositoryId, output(taskNodeId(inRepo[0].id), 'verification'));
      } else {
        const agreed = [...new Set(inRepo.map((task) => task.baselineCommit))];
        if (agreed.length > 1) {
          throw new PluginError(
            'INVALID_PLAN',
            '同仓整合任务必须约定相同的起始基线：' + repositoryId
          );
        }
        const [baselineCommit] = agreed;
        const integration = add('ply.repo-integrate', {
          id: `${id}:integrate:${ordinal + 1}`,
          scope: { repositoryId, milestoneId: milestone.id },
          config: baselineCommit ? { baselineCommit } : {},
          deps: [planGate],
          inputs: {
            candidates: sources,
            scenarios,
            base: base ? [base] : [],
          },
        });
        carryCandidates.set(repositoryId, output(integration.id, 'commit'));
        carryReports.set(repositoryId, output(integration.id, 'verification'));
      }
    }
    // Carry forward the unchanged repositories without making unrelated tasks
    // consume their commits. Combination verification does consume all candidates.
    const commits = [...carryCandidates.values()];
    const repositoryReports = [...carryReports.values()];
    const cumulativeScope = [...carryCandidates.keys()];
    const verify =
      cumulativeScope.length > 1
        ? add('ply.bundle-verify', {
            id: `${id}:verify`,
            config: {},
            scope: { milestoneId: milestone.id, repositoryIds: cumulativeScope },
            deps: [planGate],
            inputs: { candidates: commits, scenarios },
          })
        : undefined;
    previous = add('ply.milestone-gate', {
      id,
      config: { title: milestone.title, acceptance: milestone.acceptance },
      scope: { milestoneId: milestone.id, repositoryIds: cumulativeScope },
      deps: [
        planGate,
        ...milestone.tasks.map((task) => ({
          nodeId: taskNodeId(task.id),
          gate: 'accepted' as const,
        })),
      ],
      inputs: {
        candidates: commits,
        repositoryReports,
        bundle: verify ? [output(verify.id, 'bundle')] : [],
        verification: verify ? [output(verify.id, 'verification')] : [],
      },
    });
  }
  if (!previous) throw new PluginError('INVALID_PLAN', '开发计划不能为空');
  const review = add('ply.candidate-review', {
    id: `${planNodeId}:review`,
    config: {},
    scope: {},
    deps: [{ nodeId: previous.id, gate: 'accepted' }],
    inputs: {
      bundle: [output(previous.id, 'bundle')],
      technical: planNode.inputs.technical ?? [],
      plan: [output(planNode.id, 'plan')],
    },
  });
  const acceptance = add('ply.manual-acceptance', {
    id: `${planNodeId}:acceptance`,
    config: {},
    scope: {},
    deps: [],
    inputs: {
      bundle: [output(review.id, 'bundle')],
      review: [output(review.id, 'review')],
      scenarios,
    },
  });
  add('ply.archive', {
    id: `${planNodeId}:archive`,
    config: { strategy: template.deliveryStrategy ?? 'independent' },
    scope: {},
    deps: [{ nodeId: acceptance.id, gate: 'accepted' }],
    inputs: {
      bundle: [output(acceptance.id, 'bundle')],
      scenarios,
      acceptance: [output(acceptance.id, 'acceptance')],
    },
  });
  const base = template.nodes.filter(
    (node) => !generated.some((candidate) => candidate.id === node.id)
  );
  lockTemplate(registry, { ...template, nodes: [...base, ...generated] }, repositoryIds);
  return generated;
}
