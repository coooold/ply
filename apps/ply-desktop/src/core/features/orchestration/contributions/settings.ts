import { z } from 'zod';
import { defineSettingsSchemaContribution } from '@core/primitives/settings/api';

export const requirementDocumentsDirectorySchema = z
  .string()
  .max(4096)
  .refine((value) => value.startsWith('/') && !value.includes('\0'), '请选择本机的绝对目录。');

export const orchestrationSettingsSchemaContribution = defineSettingsSchemaContribution({
  key: 'orchestration',
  schema: z.strictObject({ requirementDocumentsDirectory: requirementDocumentsDirectorySchema }),
});
