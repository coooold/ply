import type { AgentProviderId } from '@ply/plugins/agents/types';
import { hostRefFromConnectionId } from '@core/features/agents/api/browser/client';
import { useAgentInstallationStatuses } from '@core/features/agents/api/browser/use-agent-installation-statuses';
import { useAgents } from '@core/features/agents/api/browser/use-agents';
import { buildAgentOptions, type AgentDisableReason } from './agent-selector-options';

export function useAgentAvailability({
  connectionId,
  getDisabledReason,
  value,
}: {
  connectionId?: string;
  getDisabledReason?: AgentDisableReason;
  value: AgentProviderId | null;
}) {
  const host = hostRefFromConnectionId(connectionId);
  const { data: agents } = useAgents(host);
  const { data: statuses } = useAgentInstallationStatuses(host);

  return buildAgentOptions(agents ?? [], statuses, value, getDisabledReason);
}
