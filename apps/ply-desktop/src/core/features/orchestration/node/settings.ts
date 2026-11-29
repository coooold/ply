import { homedir } from 'node:os';
import { join } from 'node:path';
import { defineSettingsContribution } from '@core/primitives/settings/api';
import { orchestrationSettingsSchemaContribution } from '../contributions/settings';

export const orchestrationSettingsContribution = defineSettingsContribution({
  ...orchestrationSettingsSchemaContribution,
  defaults: () => ({
    requirementDocumentsDirectory: join(homedir(), 'Documents', 'ply', '需求文档'),
  }),
});
