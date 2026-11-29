import { LOCAL_HOST_REF } from '@ply/core/primitives/host/api';
import { useAgentInstallationStatuses } from '@core/features/agents/api/browser/use-agent-installation-statuses';
import { useAgents } from '@core/features/agents/api/browser/use-agents';
import { agentSupportsAcp } from '@core/primitives/agents/api';

export function useInstalledTaskAgents(): Set<string> {
  const { data: agents } = useAgents(LOCAL_HOST_REF);
  const { data: statuses } = useAgentInstallationStatuses(LOCAL_HOST_REF);
  const installed = new Set(statuses?.filter((s) => s.status === 'available').map((s) => s.id));
  return new Set(
    agents?.filter((a) => installed.has(a.id) && agentSupportsAcp(a.capabilities)).map((a) => a.id)
  );
}
