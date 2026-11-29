import { isSupportedAgentProviderId, type AgentProviderId } from '@ply/plugins/agents/types';
import type { AgentPayload, DependencyStatus } from '@core/primitives/agents/api';

export type AgentDisableReason = (
  agent: Pick<AgentPayload, 'id' | 'name' | 'capabilities'>
) => string | null | undefined;

export interface AgentOption {
  label: string;
  agentId: AgentProviderId;
  disabledReason?: string;
}

export function buildAgentOptions(
  agents: readonly Pick<AgentPayload, 'id' | 'name' | 'capabilities'>[],
  statuses: readonly { id: string; status: DependencyStatus }[] | undefined,
  value: AgentProviderId | null,
  getDisabledReason?: AgentDisableReason
): AgentOption[] {
  const statusById = new Map(statuses?.map(({ id, status }) => [id, status]));

  return agents.flatMap((agent) => {
    const { id, name } = agent;
    if (!isSupportedAgentProviderId(id)) return [];
    const status = statusById.get(id);
    // Avoid disabling an already-selected agent simply because its status query is pending.
    const installed = status === 'available' || (status === undefined && id === value);
    const disabledReason = installed
      ? (getDisabledReason?.(agent) ?? undefined)
      : status === undefined && statuses === undefined
        ? '正在检查安装状态…'
        : '未安装';

    return [{ label: name, agentId: id, disabledReason }];
  });
}
