import type { NodePlugin } from '../../../api/plugins/protocol';
import { manualAcceptanceHandler, simpleManualAcceptanceHandler } from './handler';
import { manualAcceptanceManifest, simpleManualAcceptanceManifest } from './manifest';

export const manualAcceptancePlugin: NodePlugin = {
  manifest: manualAcceptanceManifest,
  handler: manualAcceptanceHandler,
};
export const simpleManualAcceptancePlugin: NodePlugin = {
  manifest: simpleManualAcceptanceManifest,
  handler: simpleManualAcceptanceHandler,
};
