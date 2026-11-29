import type { SerializedHostRef } from '@ply/core/primitives/host/api';
import { useCallback, useState } from 'react';
import {
  agentSupportsAcp,
  agentSupportsAutoApprove,
  type AgentCapabilities,
} from '@core/primitives/agents/api';
import { useProviderSettings } from './provider-preferences';

export interface ConversationLaunchSettings {
  autoApprove: boolean;
  useChatUi: boolean;
}

/** Only automation drafts can choose a terminal agent; interactive tasks always use chat. */
export function useConversationLaunchSettings(
  host: SerializedHostRef,
  providerId: string | null,
  capabilities: AgentCapabilities | undefined,
  automationLaunchSettings?: ConversationLaunchSettings
) {
  const { settings, ready } = useProviderSettings(providerId ? { host, providerId } : null);
  const [draft, setDraft] = useState(automationLaunchSettings);
  const useChatUi = !draft || (agentSupportsAcp(capabilities) && draft.useChatUi);
  const supportsAutoApprove = agentSupportsAutoApprove(capabilities, useChatUi ? 'acp' : 'pty');

  const setAutoApprove = useCallback(
    (autoApprove: boolean) => {
      if (supportsAutoApprove) setDraft((current) => current && { ...current, autoApprove });
    },
    [supportsAutoApprove]
  );
  const setUseChatUi = useCallback((useChatUi: boolean) => {
    setDraft((current) =>
      current && current.useChatUi !== useChatUi ? { ...current, useChatUi } : current
    );
  }, []);

  return {
    ready,
    settings,
    autoApprove: supportsAutoApprove && draft?.autoApprove === true,
    setAutoApprove,
    useChatUi,
    setUseChatUi,
  };
}
