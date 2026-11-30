import { z } from 'zod';
import { builtinPluginDescriptors } from '@core/features/orchestration/api/plugins/builtin-catalog';
import { pluginTextSettingsSchema } from '@core/features/orchestration/api/plugins/plugin-settings';
import { requirementAnalysisConfigSchema } from '@core/features/orchestration/api/plugins/schemas';
import { defineSettingsContribution } from '@core/primitives/settings/api';

const pluginSettingsSchema = z.strictObject({
  // Keyed by stable plugin ID, not a specific installed version.
  disabledPluginIds: z.array(z.string().min(1)),
  textOverrides: pluginTextSettingsSchema
    .transform((values) => (Object.keys(values).length ? values : undefined))
    .optional(),
});

const declaredFields = new Map<string, Set<string>>();
for (const plugin of builtinPluginDescriptors) {
  const keys = declaredFields.get(plugin.id) ?? new Set<string>();
  for (const { key } of plugin.settings ?? []) keys.add(key);
  if (keys.size > 0) declaredFields.set(plugin.id, keys);
}

/** Removed settings remain readable/inert and may be retained or cleared, but not written anew. */
function validatePluginSettingsUpdate(
  { textOverrides }: z.infer<typeof pluginSettingsSchema>,
  previous: z.infer<typeof pluginSettingsSchema>
): void {
  for (const [id, fields] of Object.entries(textOverrides ?? {})) {
    const known = declaredFields.get(id);
    const prior = previous.textOverrides?.[id];
    if (!known && !prior) throw new Error(`插件未声明文本设置：${id}`);
    for (const [key, value] of Object.entries(fields)) {
      if (!known?.has(key) && prior?.[key] !== value) {
        throw new Error(`插件未声明文本设置：${id}.${key}`);
      }
      if (id === 'ply.requirements' && key === 'qualityGate' && prior?.[key] !== value) {
        const result = requirementAnalysisConfigSchema.safeParse({ qualityGate: value });
        if (!result.success)
          throw new Error(result.error.issues[0]?.message ?? '需求质量门禁格式不正确');
      }
    }
  }
}

export const pluginSettingsContribution = defineSettingsContribution({
  key: 'plugins',
  schema: pluginSettingsSchema,
  defaults: () => ({ disabledPluginIds: [] }),
  validateUpdate: validatePluginSettingsUpdate,
});
