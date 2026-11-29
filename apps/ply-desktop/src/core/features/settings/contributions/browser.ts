import { settingsModalDef } from '../browser/settings-modal';
import { settingsViewRuntime } from '../browser/settings-view';

export const settingsBrowserContributions = {
  views: [settingsViewRuntime],
  modalDefs: [settingsModalDef],
} as const;
