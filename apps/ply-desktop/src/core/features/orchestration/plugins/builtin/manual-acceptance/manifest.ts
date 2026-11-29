import { defineBuiltinNode } from '../_shared/define-builtin-node';
import {
  inputAcceptance,
  inputBundle,
  inputReview,
  inputScenarios,
  outputBundle,
} from '../_shared/ports';

export const manualAcceptanceManifest = defineBuiltinNode('manual-acceptance', '人工测试验收', {
  decision: 'owner',
  inputs: [inputBundle, inputReview, inputScenarios],
  outputs: [outputBundle, inputAcceptance],
});
