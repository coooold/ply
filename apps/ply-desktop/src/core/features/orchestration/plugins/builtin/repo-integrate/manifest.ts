import { REPO_INTEGRATE, VERIFICATION_RUN } from '../../../api/plugins/capabilities';
import { defineBuiltinNode } from '../_shared/define-builtin-node';
import {
  inputBase,
  inputCandidates,
  inputScenarios,
  outputCommit,
  outputVerification,
} from '../_shared/ports';

export const repoIntegrateManifest = defineBuiltinNode('repo-integrate', '同仓整合', {
  config: 'config.repo-integrate',
  scope: 'repository',
  inputs: [{ ...inputCandidates, minimum: 2 }, inputScenarios, inputBase],
  outputs: [outputCommit, outputVerification],
  services: [REPO_INTEGRATE, VERIFICATION_RUN],
});
