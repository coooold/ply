import type { NodePlugin } from '../../../api/plugins/protocol';
import { developmentPlanHandler } from './handler';
import { developmentPlanManifest } from './manifest';

export const developmentPlanPlugin: NodePlugin = {
  manifest: developmentPlanManifest,
  handler: developmentPlanHandler,
};
