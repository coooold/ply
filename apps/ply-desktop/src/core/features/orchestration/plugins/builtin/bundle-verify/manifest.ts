import { VERIFICATION_RUN } from '../../../api/plugins/capabilities';
import { defineBuiltinNode } from '../_shared/define-builtin-node';
import {
  inputCandidates,
  inputScenarios,
  outputBundle,
  outputVerification,
} from '../_shared/ports';

export const bundleVerifyManifest = defineBuiltinNode('bundle-verify', '跨仓联调', {
  scope: 'milestone',
  inputs: [{ ...inputCandidates, minimum: 2 }, inputScenarios],
  outputs: [outputBundle, outputVerification],
  services: [VERIFICATION_RUN],
});
