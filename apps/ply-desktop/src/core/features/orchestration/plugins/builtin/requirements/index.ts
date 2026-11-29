import type { NodePlugin } from '../../../api/plugins/protocol';
import { requirementsHandler } from './handler';
import { requirementsManifest } from './manifest';

export const requirementsPlugin: NodePlugin = {
  manifest: requirementsManifest,
  handler: requirementsHandler,
};
