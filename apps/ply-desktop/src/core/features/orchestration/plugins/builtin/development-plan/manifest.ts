import { defineBuiltinNode } from '../_shared/define-builtin-node';
import {
  inputInterfaces,
  inputRequirements,
  inputScenarios,
  inputTechnical,
  port,
} from '../_shared/ports';

export const developmentPlanManifest = defineBuiltinNode('development-plan', '开发计划', {
  authoring: true,
  decision: 'owner',
  inputs: [inputRequirements, inputTechnical, inputScenarios, inputInterfaces],
  outputs: [port('plan', 'development.plan')],
});
