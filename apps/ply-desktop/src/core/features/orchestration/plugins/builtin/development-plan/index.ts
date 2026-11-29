import type { NodePlugin } from '../../../api/plugins/protocol';
import { developmentPlanHandler } from './handler';
import { developmentPlanManifest, developmentPlanV2Manifest } from './manifest';

export const developmentPlanPlugin: NodePlugin = {
  manifest: developmentPlanManifest,
  handler: developmentPlanHandler,
};

export const developmentPlanV2Plugin: NodePlugin = {
  manifest: developmentPlanV2Manifest,
  handler: developmentPlanHandler,
};
