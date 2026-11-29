import type { NodePlugin } from '../../../api/plugins/protocol';
import { repoIntegrateHandler } from './handler';
import { repoIntegrateManifest } from './manifest';

export const repoIntegratePlugin: NodePlugin = {
  manifest: repoIntegrateManifest,
  handler: repoIntegrateHandler,
};
