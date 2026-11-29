import type { NodePlugin } from '../../../api/plugins/protocol';
import { milestoneGateHandler } from './handler';
import { milestoneGateManifest } from './manifest';

export const milestoneGatePlugin: NodePlugin = {
  manifest: milestoneGateManifest,
  handler: milestoneGateHandler,
};
