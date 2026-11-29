import {
  DEFAULT_GENERAL_AGENT_PROVIDER,
  generalAgentTaskExecutionSchema,
  type GeneralAgentTaskExecution,
} from '@core/primitives/agents/api/general-agent-task-execution';
import { defineSettingsContribution } from '@core/primitives/settings/api';

export const generalAgentTaskSettingsContribution = defineSettingsContribution<
  'generalAgentTask',
  GeneralAgentTaskExecution
>({
  key: 'generalAgentTask',
  schema: generalAgentTaskExecutionSchema,
  // A provider default follows the user's current login and configured endpoint, rather than
  // imposing a model name that may not be present on that account.
  defaults: { provider: DEFAULT_GENERAL_AGENT_PROVIDER },
});
