import type { NodePlugin } from '../../../api/plugins/protocol';
import { archiveHandler } from './handler';
import { archiveManifest } from './manifest';

export const archivePlugin: NodePlugin = { manifest: archiveManifest, handler: archiveHandler };
