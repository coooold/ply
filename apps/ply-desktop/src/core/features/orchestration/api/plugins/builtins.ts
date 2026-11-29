import { archivePlugin } from '../../plugins/builtin/archive';
import { bundleVerifyPlugin } from '../../plugins/builtin/bundle-verify';
import { candidateReviewPlugin } from '../../plugins/builtin/candidate-review';
import { developmentPlanPlugin } from '../../plugins/builtin/development-plan';
import { legacyPlugin } from '../../plugins/builtin/legacy';
import {
  manualAcceptancePlugin,
  simpleManualAcceptancePlugin,
} from '../../plugins/builtin/manual-acceptance';
import { milestoneGatePlugin } from '../../plugins/builtin/milestone-gate';
import { repoIntegratePlugin } from '../../plugins/builtin/repo-integrate';
import { repoTaskPlugin, simpleRepoTaskPlugin } from '../../plugins/builtin/repo-task';
import { requirementAnalysisPlugin, requirementsPlugin } from '../../plugins/builtin/requirements';
import { technicalDesignPlugin } from '../../plugins/builtin/technical-design';
import { testDesignPlugin } from '../../plugins/builtin/test-design';
import { type InputSource, type Template, generatedPluginTypes } from './graph';
import { type NodePlugin, PluginError } from './protocol';
import { NodeRegistry } from './registry';
import { registerBuiltinSchemas } from './schemas';

const templateVersion = '1.0.0';

// Defaults use these selected implementations; retain prior versions in the registry
// separately when updating nodes with locked workflows still using an old version.
const defaultTemplatePlugins: readonly NodePlugin[] = [
  requirementAnalysisPlugin,
  technicalDesignPlugin,
  testDesignPlugin,
  developmentPlanPlugin,
  repoTaskPlugin,
  repoIntegratePlugin,
  bundleVerifyPlugin,
  milestoneGatePlugin,
  candidateReviewPlugin,
  manualAcceptancePlugin,
  archivePlugin,
  legacyPlugin,
];

export const builtinPlugins: readonly NodePlugin[] = [
  ...defaultTemplatePlugins,
  requirementsPlugin,
  simpleRepoTaskPlugin,
  simpleManualAcceptancePlugin,
];

export function createBuiltinRegistry(): NodeRegistry {
  const registry = new NodeRegistry();
  registerBuiltinSchemas(registry);
  for (const node of builtinPlugins) registry.register(node);
  return registry;
}

function versionOf(type: string): string {
  const plugin = defaultTemplatePlugins.find(({ manifest }) => manifest.type === type);
  if (!plugin) throw new PluginError('MISSING_PLUGIN', '缺少默认模板所需节点：' + type);
  return plugin.manifest.version;
}

export function createDefaultTemplate(
  strategy: Template['deliveryStrategy'] = 'independent',
  { legacyRequirements = false }: { legacyRequirements?: boolean } = {}
): Template {
  const requirements = legacyRequirements ? requirementsPlugin : requirementAnalysisPlugin;
  const requirementDeps = (): Template['nodes'][number]['deps'] =>
    legacyRequirements ? [] : [{ nodeId: 'requirements', gate: 'accepted' }];
  const output = (nodeId: string, name: string): InputSource[] => [
    { kind: 'output', nodeId, port: name },
  ];
  return {
    id: 'ply.workbench',
    version: templateVersion,
    title: '多项目需求开发',
    developmentPlugins: Object.fromEntries(
      generatedPluginTypes.map((type) => [type, versionOf(type)])
    ),
    deliveryStrategy: strategy,
    nodes: [
      {
        id: 'requirements',
        type: 'ply.requirements',
        version: requirements.manifest.version,
        config: {},
        scope: {},
        deps: [],
        inputs: { brief: [{ kind: 'intake' }] },
      },
      {
        id: 'technical-design',
        type: 'ply.technical-design',
        version: technicalDesignPlugin.manifest.version,
        config: {},
        scope: {},
        deps: requirementDeps(),
        inputs: { requirements: output('requirements', 'document') },
      },
      {
        id: 'test-design',
        type: 'ply.test-design',
        version: testDesignPlugin.manifest.version,
        config: {},
        scope: {},
        deps: requirementDeps(),
        inputs: {
          requirements: output('requirements', 'document'),
          technical: output('technical-design', 'document'),
        },
      },
      {
        id: 'development-plan',
        type: 'ply.development-plan',
        version: developmentPlanPlugin.manifest.version,
        config: {},
        scope: {},
        deps: requirementDeps(),
        inputs: {
          requirements: output('requirements', 'document'),
          technical: output('technical-design', 'document'),
          scenarios: output('test-design', 'plan'),
          interfaces: output('technical-design', 'interfaces'),
        },
      },
    ],
  };
}
