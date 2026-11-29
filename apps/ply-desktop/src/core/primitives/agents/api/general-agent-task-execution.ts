import { z } from 'zod';

const selection = z.string().trim().min(1).max(255);
const model = z.strictObject({ key: z.literal('model'), value: selection });
const codex = z.strictObject({
  provider: z.literal('codex'),
  model: model.optional(),
  effort: z.strictObject({ key: z.literal('reasoning_effort'), value: selection }).optional(),
});
const claude = z.strictObject({
  provider: z.literal('claude'),
  model: model.optional(),
  effort: z.strictObject({ key: z.literal('effort'), value: selection }).optional(),
});

export const generalAgentTaskExecutionSchema = z.discriminatedUnion('provider', [codex, claude]);
export type GeneralAgentTaskExecution = z.infer<typeof generalAgentTaskExecutionSchema>;

export const DEFAULT_GENERAL_AGENT_PROVIDER = 'codex';
