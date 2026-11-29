import type { NodePlugin } from '../../../api/plugins/protocol';
import { candidateReviewHandler } from './handler';
import { candidateReviewManifest } from './manifest';

export const candidateReviewPlugin: NodePlugin = {
  manifest: candidateReviewManifest,
  handler: candidateReviewHandler,
};
