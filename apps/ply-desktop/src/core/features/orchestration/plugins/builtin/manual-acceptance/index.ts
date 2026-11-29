import type { NodePlugin } from '../../../api/plugins/protocol';
import { manualAcceptanceHandler } from './handler';
import { manualAcceptanceManifest } from './manifest';

export const manualAcceptancePlugin: NodePlugin = {
  manifest: manualAcceptanceManifest,
  handler: manualAcceptanceHandler,
};
