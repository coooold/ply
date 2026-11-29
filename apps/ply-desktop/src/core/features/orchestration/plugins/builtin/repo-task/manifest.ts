import { REPO_TASK, VERIFICATION_RUN } from '../../../api/plugins/capabilities';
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
