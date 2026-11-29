import { REPO_TASK, REPO_TASK_COMMIT, VERIFICATION_RUN } from '../../../api/plugins/capabilities';
import { defineBuiltinNode } from '../_shared/define-builtin-node';
import {
  inputBase,
  inputScenarios,
  outputCommit,
  outputVerification,
  port,
} from '../_shared/ports';

export const repoTaskManifest = defineBuiltinNode('repo-task', '单仓开发', {
  config: 'config.repo-task',
  scope: 'repository',
  decision: 'owner',
  inputs: [
    inputScenarios,
    port('interfaces', 'technical.interfaces', 'optional'),
    { ...port('upstream', 'repo.commit', 'many'), minimum: 0 },
    inputBase,
  ],
  outputs: [outputCommit, outputVerification],
  services: [REPO_TASK, VERIFICATION_RUN],
});

export const simpleRepoTaskManifest = defineBuiltinNode('repo-task', '单仓开发', {
  version: '2.0.0',
  config: 'config.repo-task',
  scope: 'repository',
  decision: 'owner',
  inputs: [inputBase],
  outputs: [outputCommit],
  services: [REPO_TASK, REPO_TASK_COMMIT],
});

// v2 belongs to the simple workflow; v3 is the full workflow with inline interfaces.
export const fullRepoTaskV3Manifest = {
  ...repoTaskManifest,
  version: '3.0.0',
  inputs: [
    inputScenarios,
    port('technical', 'technical.doc', 'optional'),
    { ...port('upstream', 'repo.commit', 'many'), minimum: 0 },
    inputBase,
  ],
};
