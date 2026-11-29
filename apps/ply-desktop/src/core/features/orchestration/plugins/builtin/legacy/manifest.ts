import { defineBuiltinNode } from '../_shared/define-builtin-node';
import { port } from '../_shared/ports';

export const legacyManifest = defineBuiltinNode('legacy', '旧模板兼容节点', {
  config: 'config.legacy',
  inputs: [],
  outputs: [port('record', 'legacy.record')],
});
