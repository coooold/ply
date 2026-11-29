import { DELIVERY_INSPECT, VERIFICATION_RUN } from '../../../api/plugins/capabilities';
import { defineBuiltinNode } from '../_shared/define-builtin-node';
import { inputAcceptance, inputBundle, inputScenarios, outputBundle, port } from '../_shared/ports';

export const archiveManifest = defineBuiltinNode('archive', '交付归档', {
  config: 'config.archive',
  inputs: [inputBundle, inputScenarios, inputAcceptance],
  outputs: [port('archive', 'delivery.archive'), outputBundle],
  services: [DELIVERY_INSPECT, VERIFICATION_RUN],
});
