import type { NodePlugin } from '../../../api/plugins/protocol';
import { legacyHandler } from './handler';
import { legacyManifest } from './manifest';

export const legacyPlugin: NodePlugin = { manifest: legacyManifest, handler: legacyHandler };
