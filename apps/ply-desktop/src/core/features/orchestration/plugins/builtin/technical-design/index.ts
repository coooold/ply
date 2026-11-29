import type { NodePlugin } from '../../../api/plugins/protocol';
import { technicalDesignHandler } from './handler';
import { technicalDesignManifest } from './manifest';

export const technicalDesignPlugin: NodePlugin = {
  manifest: technicalDesignManifest,
  handler: technicalDesignHandler,
};
