import { defineBuiltinNode } from '../_shared/define-builtin-node';
import { inputBrief, port } from '../_shared/ports';

export const requirementsManifest = defineBuiltinNode('requirements', '需求分析', {
  authoring: true,
  inputs: [inputBrief],
  outputs: [port('document', 'requirement.doc')],
});
