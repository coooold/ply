import type { NodePlugin } from '../../../api/plugins/protocol';
import { repoTaskHandler, simpleRepoTaskHandler } from './handler';
import { fullRepoTaskV3Manifest, repoTaskManifest, simpleRepoTaskManifest } from './manifest';

export const repoTaskPlugin: NodePlugin = { manifest: repoTaskManifest, handler: repoTaskHandler };
export const simpleRepoTaskPlugin: NodePlugin = {
  manifest: simpleRepoTaskManifest,
  handler: simpleRepoTaskHandler,
};
export const fullRepoTaskV3Plugin: NodePlugin = {
  manifest: fullRepoTaskV3Manifest,
  handler: repoTaskHandler,
};
