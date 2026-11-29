import type { NodePlugin } from '../../../api/plugins/protocol';
import { repoTaskHandler } from './handler';
import { repoTaskManifest } from './manifest';

export const repoTaskPlugin: NodePlugin = { manifest: repoTaskManifest, handler: repoTaskHandler };
