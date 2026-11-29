import type { TemplateNode } from '../api/plugins/graph';

// A consumed output also gates its consumer, even when no explicit gate is configured.
export function workflowDependencies(node: TemplateNode) {
  const dependencies = new Map<string, 'accepted' | 'checked' | 'input'>(
    node.deps.map(({ nodeId, gate }) => [nodeId, gate])
  );
  for (const sources of Object.values(node.inputs)) {
    for (const source of sources) {
      if (source.kind === 'output' && !dependencies.has(source.nodeId)) {
        dependencies.set(source.nodeId, 'input');
      }
    }
  }
  return dependencies;
}

export function dependencyLanes<T extends { id: string }>(
  entries: readonly T[],
  dependencies: (entry: T) => Iterable<string>
): T[][] {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const depths = new Map<string, number>();
  const visiting = new Set<string>();
  function depth(entry: T): number {
    const existing = depths.get(entry.id);
    if (existing !== undefined) return existing;

    // The template is validated on the host. Keep an unexpected projection cycle renderable.
    if (visiting.has(entry.id)) return 0;
    visiting.add(entry.id);
    let level = 0;
    for (const id of dependencies(entry)) {
      const upstream = byId.get(id);
      if (upstream) level = Math.max(level, 1 + depth(upstream));
    }
    visiting.delete(entry.id);
    depths.set(entry.id, level);
    return level;
  }

  const lanes: T[][] = [];
  for (const entry of entries) (lanes[depth(entry)] ??= []).push(entry);
  return lanes.filter(Boolean);
}

const plannedStages = [
  { type: 'development', title: '开发', pending: '批准开发计划后生成里程碑和单仓任务。' },
  {
    type: 'ply.candidate-review',
    title: '需求级代码审查',
    pending: '全部里程碑签收后，审查最终交付候选。',
  },
  {
    type: 'ply.manual-acceptance',
    title: '人工测试验收',
    pending: '使用已通过需求级代码审查的候选进行验收。',
  },
  {
    type: 'ply.archive',
    title: '归档',
    pending: '人工验收签收后，核对交付分支并归档。',
  },
] as const;

const developmentTypes = new Set([
  'ply.repo-task',
  'ply.repo-integrate',
  'ply.bundle-verify',
  'ply.milestone-gate',
]);

type WorkbenchStep = { id: string; tabId: string; dependencies: string[] } & (
  | { kind: 'node'; node: TemplateNode }
  | { kind: 'development'; title: string }
  | { kind: 'planned'; title: string; pending: string }
);

const phaseTabId = (type: string) => 'phase:' + type;

export function layoutWorkbenchSteps(nodes: readonly TemplateNode[], workflow?: 'simple') {
  const stages =
    workflow === 'simple'
      ? plannedStages.filter(({ type }) => type !== 'ply.candidate-review')
      : plannedStages;
  const development = nodes.filter(
    (node) => node.scope.milestoneId || developmentTypes.has(node.type)
  );
  const ids = new Set(nodes.map(({ id }) => id));
  function reserve(type: string) {
    let id = 'workbench-phase:' + type;
    while (ids.has(id)) id += ':';
    ids.add(id);
    return id;
  }
  const materializedPhases = new Map(
    stages.map(({ type }) => [type, nodes.find((node) => node.type === type)])
  );
  const phaseTabsByNode = new Map(
    [...materializedPhases].flatMap(([type, node]) => (node ? [[node.id, phaseTabId(type)]] : []))
  );
  const developmentId = reserve('development');
  const developmentNodeIds = new Set(development.map(({ id }) => id));
  const toStepId = (id: string) => (developmentNodeIds.has(id) ? developmentId : id);
  const steps: WorkbenchStep[] = nodes
    .filter(({ id }) => !developmentNodeIds.has(id))
    .map((node) => ({
      id: node.id,
      tabId: phaseTabsByNode.get(node.id) ?? 'node:' + node.id,
      dependencies: [...new Set([...workflowDependencies(node).keys()].map(toStepId))],
      kind: 'node',
      node,
    }));

  // Only the placeholders use the planned sequence. Once materialized, actual edges win.
  let previous = nodes.find(({ type }) => type === 'ply.development-plan')?.id;
  for (const stage of stages) {
    const materialized = materializedPhases.get(stage.type);
    if (stage.type === 'development' && development.length) {
      const dependencies = new Set(
        development.flatMap((node) => [...workflowDependencies(node).keys()]).map(toStepId)
      );
      dependencies.delete(developmentId);
      steps.push({
        id: developmentId,
        tabId: phaseTabId(stage.type),
        dependencies: [...dependencies],
        kind: 'development',
        title: stage.title,
      });
      previous = developmentId;
    } else if (materialized) {
      previous = toStepId(materialized.id);
    } else {
      const id = stage.type === 'development' ? developmentId : reserve(stage.type);
      steps.push({
        id,
        tabId: phaseTabId(stage.type),
        dependencies: previous ? [previous] : [],
        kind: 'planned',
        title: stage.title,
        pending: stage.pending,
      });
      previous = id;
    }
  }
  return { lanes: dependencyLanes(steps, (step) => step.dependencies), development };
}
