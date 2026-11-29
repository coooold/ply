import { automationsModal } from '../browser/automations-modal';
import { automationsViewRuntime } from '../browser/automations-view';

export const automationsBrowserContributions = {
  views: [automationsViewRuntime],
  modalDefs: [automationsModal],
} as const;
