import { z } from 'zod';
import { defineSettingsContribution } from '@core/primitives/settings/api';

const pluginSettingsSchema = z.object({
  // Keyed by stable plugin ID, not a specific installed version.
  disabledPluginIds: z.array(z.string().min(1)),
});

export const pluginSettingsContribution = defineSettingsContribution({
  key: 'plugins',
  schema: pluginSettingsSchema,
  defaults: () => ({ disabledPluginIds: [] }),
});
