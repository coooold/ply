import { defineBuiltinNode } from '../_shared/define-builtin-node';
import { inputBundle, inputReview, inputTechnical, outputBundle, port } from '../_shared/ports';

export const candidateReviewManifest = defineBuiltinNode('candidate-review', '需求级审查', {
  authoring: true,
  inputs: [inputBundle, inputTechnical, port('plan', 'development.plan')],
  outputs: [outputBundle, inputReview],
});
