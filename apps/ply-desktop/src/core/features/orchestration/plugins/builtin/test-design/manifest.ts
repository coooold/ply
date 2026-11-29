import { defineBuiltinNode } from '../_shared/define-builtin-node';
import { inputRequirements, inputTechnical, port } from '../_shared/ports';

export const testDesignManifest = defineBuiltinNode('test-design', '测试方案', {
  authoring: true,
  inputs: [inputRequirements, inputTechnical],
  outputs: [port('plan', 'test.plan')],
});
