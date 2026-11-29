import type { AgentProviderId } from '@ply/plugins/agents/types';
import { useMemo, useState } from 'react';
import { hostRefFromConnectionId } from '@core/features/agents/api/browser/client';
import { useAgentInstallationStatuses } from '@core/features/agents/api/browser/use-agent-installation-statuses';
import { useAgents } from '@core/features/agents/api/browser/use-agents';
import { useAppSettingsKey } from '@core/features/settings/api/browser/use-app-settings-key';
import { agentSupportsAcp } from '@core/primitives/agents/api';
import { resolveConversationProviderSelection } from '../../browser/provider-selection';

export type EffectiveProvider = {
  providerId: AgentProviderId | null;
  setProviderOverride: (id: AgentProviderId | null) => void;
  createDisabled: boolean;
};

export function useEffectiveProvider(
  connectionId?: string,
  initialOverride?: AgentProviderId,
  {
    chatOnly = false,
    recentProviderId,
    requireExplicitProvider = false,
  }: {
    chatOnly?: boolean;
    recentProviderId?: AgentProviderId;
    requireExplicitProvider?: boolean;
  } = {}
): EffectiveProvider {
  const [providerOverride, setProviderOverride] = useState<AgentProviderId | null>(
    initialOverride ?? null
  );

  const { value: defaultAgentValue } = useAppSettingsKey('defaultAgent');
  const host = hostRefFromConnectionId(connectionId);
  const { data: agents } = useAgents(host);
  const chatProviderIds = useMemo(
    () =>
      chatOnly
        ? new Set(
            (agents ?? [])
              .filter((agent) => agentSupportsAcp(agent.capabilities))
              .map((agent) => agent.id as AgentProviderId)
          )
        : undefined,
    [agents, chatOnly]
  );
  const orderedProviderIds = useMemo(
    () => (agents ?? []).map((agent) => agent.id as AgentProviderId),
    [agents]
  );
  const defaultProviderId =
    defaultAgentValue && orderedProviderIds.includes(defaultAgentValue) ? defaultAgentValue : null;

  const { data: statuses } = useAgentInstallationStatuses(host);
  const availabilityKnown = statuses !== undefined;

  const installedProviderIds = useMemo(
    () =>
      (statuses ?? []).filter((s) => s.status === 'available').map((s) => s.id as AgentProviderId),
    [statuses]
  );

  const { providerId, createDisabled } = resolveConversationProviderSelection({
    orderedProviderIds,
    defaultProviderId,
    providerOverride,
    recentProviderId,
    requireExplicitProvider,
    installedProviderIds,
    availabilityKnown,
    eligibleProviderIds: chatProviderIds,
  });

  return { providerId, setProviderOverride, createDisabled };
}
