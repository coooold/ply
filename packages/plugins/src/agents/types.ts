declare const agentProviderIdBrand: unique symbol;

export type AgentProviderId = string & { readonly [agentProviderIdBrand]?: 'AgentProviderId' };

export const SUPPORTED_AGENT_IDS = ['codex', 'claude'] as const;
export type SupportedAgentProviderId = (typeof SUPPORTED_AGENT_IDS)[number];

export function isSupportedAgentProviderId(value: unknown): value is SupportedAgentProviderId {
  return SUPPORTED_AGENT_IDS.some((id) => value === id);
}

export function asAgentProviderId(id: string): AgentProviderId {
  return id as AgentProviderId;
}
