import {
  ARTIFACT_PUBLISH,
  ARTIFACT_READ,
  AUTHORING_DRAFT,
} from '../../../api/plugins/capabilities';
import {
  schemaRef,
  WORKFLOW_NODE_PROTOCOL_VERSION,
  type CapabilityRef,
  type NodeManifest,
} from '../../../api/plugins/protocol';

export function defineBuiltinNode(
  id: string,
  title: string,
  options: Pick<NodeManifest, 'inputs' | 'outputs'> & {
    version?: string;
    config?: string;
    decision?: NodeManifest['decision'];
    scope?: NodeManifest['scope'];
    settings?: NodeManifest['settings'];
    services?: CapabilityRef[];
    authoring?: boolean;
  }
): NodeManifest {
  return {
    type: 'ply.' + id,
    version: options.version ?? '1.0.0',
    protocol: WORKFLOW_NODE_PROTOCOL_VERSION,
    title,
    scope: options.scope ?? 'requirement',
    inputs: options.inputs,
    outputs: options.outputs,
    configSchema: schemaRef(options.config ?? 'config.empty'),
    capabilities: [
      ...[ARTIFACT_READ, ARTIFACT_PUBLISH, ...(options.services ?? [])].map((ref) => ({
        ...ref,
        required: true,
      })),
      ...(options.authoring ? [{ ...AUTHORING_DRAFT, required: false }] : []),
    ],
    decision: options.decision ?? 'none',
    ...(options.settings && { settings: options.settings }),
  };
}
