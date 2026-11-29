import type { NodePlugin } from '../../../api/plugins/protocol';
import { testDesignHandler } from './handler';
import { testDesignManifest } from './manifest';

export const testDesignPlugin: NodePlugin = {
  manifest: testDesignManifest,
  handler: testDesignHandler,
};
