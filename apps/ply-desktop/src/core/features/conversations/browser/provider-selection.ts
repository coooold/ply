import { isSupportedAgentProviderId, type AgentProviderId } from '@ply/plugins/agents/types';

type ResolveConversationProviderSelectionParams = {
  orderedProviderIds: AgentProviderId[];
  defaultProviderId: AgentProviderId | null;
  providerOverride: AgentProviderId | null;
  recentProviderId?: AgentProviderId;
  requireExplicitProvider?: boolean;
  installedProviderIds: AgentProviderId[];
  availabilityKnown: boolean;
  eligibleProviderIds?: ReadonlySet<AgentProviderId>;
};

export type ConversationProviderSelection = {
  providerId: AgentProviderId | null;
  createDisabled: boolean;
};

export function resolveConversationProviderSelection({
  orderedProviderIds,
  defaultProviderId,
  providerOverride,
  recentProviderId,
  requireExplicitProvider = false,
  installedProviderIds,
  availabilityKnown,
  eligibleProviderIds,
}: ResolveConversationProviderSelectionParams): ConversationProviderSelection {
  const isEligible = (id: AgentProviderId) =>
    isSupportedAgentProviderId(id) && (eligibleProviderIds?.has(id) ?? true);
  const eligibleDefault =
    defaultProviderId && isEligible(defaultProviderId) ? defaultProviderId : null;
  const installedSet = new Set(installedProviderIds.filter(isEligible));
  const availableRecentProviderId =
    recentProviderId &&
    installedSet.has(recentProviderId) &&
    orderedProviderIds.includes(recentProviderId)
      ? recentProviderId
      : undefined;
  const fallbackProviderId =
    availabilityKnown && (!eligibleDefault || !installedSet.has(eligibleDefault))
      ? orderedProviderIds.find((id) => installedSet.has(id))
      : undefined;

  const noInstalledAgents = availabilityKnown && installedSet.size === 0;
  const effectiveDefaultProviderId =
    noInstalledAgents || requireExplicitProvider
      ? null
      : (availableRecentProviderId ?? fallbackProviderId ?? eligibleDefault);
  const providerId =
    providerOverride && isEligible(providerOverride)
      ? providerOverride
      : effectiveDefaultProviderId;
  const providerInstalled = providerId ? installedSet.has(providerId) : false;

  return {
    providerId,
    createDisabled: providerId === null || (availabilityKnown && !providerInstalled),
  };
}
