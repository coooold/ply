import type { NodePlugin } from '../../../api/plugins/protocol';
import { bundleVerifyHandler } from './handler';
import { bundleVerifyManifest } from './manifest';

export const bundleVerifyPlugin: NodePlugin = {
  manifest: bundleVerifyManifest,
  handler: bundleVerifyHandler,
};
