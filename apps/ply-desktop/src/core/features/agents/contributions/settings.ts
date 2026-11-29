import { isSupportedAgentProviderId, type AgentProviderId } from '@ply/plugins/agents/types';
import { z } from 'zod';
import { defineSettingsContribution } from '@core/primitives/settings/api';

export const DEFAULT_AGENT_ID = 'claude' satisfies AgentProviderId;

const defaultAgentSchema = z
  .string()
  .trim()
  .min(1)
  // Old preferences are not rewritten as conversation or automation providers.
  .transform((id) => (isSupportedAgentProviderId(id) ? id : DEFAULT_AGENT_ID))
  .optional()
  .default(DEFAULT_AGENT_ID);

export const defaultAgentSettingsContribution = defineSettingsContribution<
  'defaultAgent',
  AgentProviderId
>({
  key: 'defaultAgent',
  schema: defaultAgentSchema,
  defaults: DEFAULT_AGENT_ID,
});
