import { defineBuiltinNode } from '../_shared/define-builtin-node';
import { inputInterfaces, inputRequirements, port } from '../_shared/ports';

export const technicalDesignManifest = defineBuiltinNode('technical-design', '技术方案', {
  authoring: true,
  inputs: [inputRequirements],
  outputs: [port('document', 'technical.doc'), inputInterfaces],
});
