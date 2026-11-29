import { archiveManifest } from '../../plugins/builtin/archive/manifest';
import { simpleManualAcceptanceManifest } from '../../plugins/builtin/manual-acceptance/manifest';
import { simpleRepoTaskManifest } from '../../plugins/builtin/repo-task/manifest';
import type { InputSource, Template, TemplateNode } from './graph';
import { PluginError, type Ref } from './protocol';

export const SIMPLE_WORKBENCH_TEMPLATE_ID = 'ply.simple-delivery';
const repositoryPlaceholder = '$repository';
const scenarioPlaceholder: Ref = {
  kind: 'test.plan',
  schemaVersion: 1,
  id: '$simple-test-plan',
  revision: '1',
};
function planSource(): InputSource {
  return { kind: 'artifact', ref: { ...scenarioPlaceholder } };
}

function output(nodeId: string, port: string): InputSource[] {
  return [{ kind: 'output', nodeId, port }];
}

export function createSimpleTemplate(): Template {
  return {
    id: SIMPLE_WORKBENCH_TEMPLATE_ID,
    title: '简化流程（开发 → 测试 → 归档）',
    version: '1',
    workflow: 'simple',
    nodes: [
      {
        id: 'develop',
        type: simpleRepoTaskManifest.type,
        version: simpleRepoTaskManifest.version,
        scope: { repositoryId: repositoryPlaceholder },
        config: { goal: '按开发说明完成修改', modulePaths: [] },
        deps: [],
        inputs: {},
      },
      {
        id: 'test',
        type: simpleManualAcceptanceManifest.type,
        version: simpleManualAcceptanceManifest.version,
        scope: {},
        config: {},
        deps: [{ nodeId: 'develop', gate: 'accepted' }],
        inputs: { candidates: output('develop', 'commit'), scenarios: [planSource()] },
      },
      {
        id: 'archive',
        type: archiveManifest.type,
        version: archiveManifest.version,
        scope: {},
        config: { strategy: 'independent' },
        deps: [{ nodeId: 'test', gate: 'accepted' }],
        inputs: {
          bundle: output('test', 'bundle'),
          acceptance: output('test', 'acceptance'),
          scenarios: [planSource()],
        },
      },
    ],
  };
}

function topology(node: TemplateNode) {
  // Schema parsing already normalizes the order of properties within each object;
  // the input port record may be entered in any order in Settings.
  return JSON.stringify([
    node.id,
    node.type,
    node.version,
    node.scope,
    node.deps,
    Object.entries(node.inputs).sort(([a], [b]) => a.localeCompare(b)),
  ]);
}

export function validateSimpleTemplate(template: Template): void {
  const expected = createSimpleTemplate().nodes;
  if (
    template.developmentPlugins !== undefined ||
    template.nodes.length !== expected.length ||
    template.nodes.some((node, index) => topology(node) !== topology(expected[index]))
  ) {
    throw new PluginError('INVALID_PLAN', '简化模板必须按开发 → 测试签收 → 归档连接节点。');
  }
}

export function bindSimpleWorkflow(
  template: Template,
  projects: readonly { repositoryId: string; modules?: string[] }[],
  goal: string,
  scenarios: Ref
): Template {
  const [develop, test, archive] = template.nodes;
  const development = projects.map(({ repositoryId, modules }, i): TemplateNode => ({
    ...develop,
    id: projects.length === 1 ? develop.id : `${develop.id}:${i + 1}`,
    scope: { repositoryId },
    config: {
      ...configProperties(develop.config),
      goal,
      modulePaths: modules ?? [],
    },
  }));
  const plan: InputSource = { kind: 'artifact', ref: scenarios };
  return {
    ...template,
    nodes: [
      ...development,
      {
        ...test,
        deps: development.map(({ id }) => ({ nodeId: id, gate: 'accepted' })),
        inputs: {
          candidates: development.flatMap(({ id }) => output(id, 'commit')),
          scenarios: [plan],
        },
      },
      {
        ...archive,
        config: {
          ...configProperties(archive.config),
          strategy: template.deliveryStrategy ?? 'independent',
        },
        inputs: { ...archive.inputs, scenarios: [plan] },
      },
    ],
  };
}

function configProperties(config: TemplateNode['config']) {
  return config && typeof config === 'object' && !Array.isArray(config) ? config : {};
}
