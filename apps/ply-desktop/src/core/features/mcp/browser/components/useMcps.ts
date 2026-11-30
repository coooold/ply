import type { HostRef } from '@ply/core/primitives/host/api';
import type { McpProvidersResponse, McpServer } from '@ply/core/primitives/mcp/api';
import { useToast } from '@ply/ui/react/primitives';
import { useMutation } from '@tanstack/react-query';
import { useCallback, useMemo } from 'react';
import { useAgentInstallationStatuses } from '@core/features/agents/api/browser/use-agent-installation-statuses';
import { useAgents } from '@core/features/agents/api/browser/use-agents';
import { getMcpClient } from '@core/features/mcp/api/browser/client';
import { useInstalledMcpServersLiveModel } from '../live-model-hooks';

export function useMcps(host: HostRef) {
  const { toast } = useToast();
  const { data: installed, isLoading: isLoadingInstalled } = useInstalledMcpServersLiveModel(host);
  const { data: agents } = useAgents(host);
  const {
    data: agentStatuses,
    isPending: isLoadingAgentStatuses,
    probeAll,
  } = useAgentInstallationStatuses(host);

  const providers = useMemo<McpProvidersResponse[]>(() => {
    const statusesById = new Map((agentStatuses ?? []).map((status) => [status.id, status]));
    return (agents ?? []).map((agent) => ({
      id: agent.id,
      name: agent.name,
      installed: statusesById.get(agent.id)?.status === 'available',
    }));
  }, [agents, agentStatuses]);

  const isLoading = isLoadingInstalled || isLoadingAgentStatuses;

  // ── Mutations ────────────────────────────────────────────────────────

  const saveMutation = useMutation({
    mutationFn: async (server: McpServer) => {
      const client = await getMcpClient();
      const result = await client.saveServer({ host, server });
      if (!result.success) throw new Error(agentConfigErrorMessage(result.error));
    },
    onError: (error) => {
      toast.error('Failed to save server', { description: error.message });
    },
  });

  const saveServer = useCallback(
    async (server: McpServer) => {
      await saveMutation.mutateAsync(server);
    },
    [saveMutation]
  );

  const removeMutation = useMutation({
    mutationFn: async (serverName: string) => {
      const client = await getMcpClient();
      const result = await client.removeServer({ host, name: serverName });
      if (!result.success) throw new Error(agentConfigErrorMessage(result.error));
    },
    onError: (error) => {
      toast.error('Failed to remove server', { description: error.message });
    },
  });

  const removeServer = useCallback(
    async (serverName: string) => {
      await removeMutation.mutateAsync(serverName);
    },
    [removeMutation]
  );

  const refreshMutation = useMutation({
    mutationFn: async () => {
      await new Promise<void>((resolve) => {
        probeAll(undefined, { onSettled: () => resolve() });
      });
    },
    onError: () => {
      toast.error('Failed to refresh MCP data');
    },
  });

  const refresh = useCallback(() => refreshMutation.mutate(), [refreshMutation]);

  return {
    installed,
    providers,
    isLoading,
    isRefreshing: refreshMutation.isPending,
    saveServer,
    removeServer,
    refresh,
  };
}

export type UseMcpsResult = ReturnType<typeof useMcps>;

function agentConfigErrorMessage(error: { type: string; message?: string; providerId?: string }) {
  return error.message ?? (error.providerId ? `Unknown provider: ${error.providerId}` : error.type);
}
