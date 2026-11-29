import { defineBuiltinNode } from '../_shared/define-builtin-node';
import { inputCandidates, outputBundle, port } from '../_shared/ports';

export const milestoneGateManifest = defineBuiltinNode('milestone-gate', '里程碑签收', {
  config: 'config.milestone',
  scope: 'milestone',
  decision: 'owner',
  inputs: [
    inputCandidates,
    port('repositoryReports', 'test.report', 'many'),
    port('bundle', 'candidate.set', 'optional'),
    port('verification', 'test.report', 'optional'),
  ],
  outputs: [outputBundle],
});
