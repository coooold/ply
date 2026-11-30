import '@ply/ui/style.css';
import { LOCAL_HOST_REF } from '@ply/core/primitives/host/api';
import type { McpServer } from '@ply/core/primitives/mcp/api';
import { Tooltip } from '@ply/ui/react/primitives';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { McpView } from '@core/features/mcp/browser/components/McpView';
import { ThemeProvider } from '@core/primitives/theme/browser/theme-provider';
import { resetWireConnection, seedWireConnection } from '@core/primitives/wire/browser/connection';

const server: McpServer = {
  name: 'configured-server',
  transport: 'http',
  url: 'https://example.test/mcp',
  providers: ['codex'],
};

const { probeAll, saveServer } = vi.hoisted(() => ({
  probeAll: vi.fn((_input: undefined, options: { onSettled: () => void }) => options.onSettled()),
  saveServer: vi.fn(async () => ({ success: true })),
}));

vi.mock('@core/features/mcp/browser/live-model-hooks', () => ({
  useInstalledMcpServersLiveModel: () => ({ data: [server], isLoading: false }),
}));
vi.mock('@core/features/mcp/api/browser/client', () => ({
  getMcpClient: async () => ({ saveServer }),
}));
vi.mock('@core/features/agents/api/browser/use-agents', () => ({
  useAgents: () => ({ data: [{ id: 'codex', name: 'Codex' }] }),
}));
vi.mock('@core/features/agents/api/browser/use-agent-installation-statuses', () => ({
  useAgentInstallationStatuses: () => ({
    data: [{ id: 'codex', status: 'available' }],
    isPending: false,
    probeAll,
  }),
}));
vi.mock('@core/features/agents/contributions/browser/agent-icon', () => ({
  AgentIcon: () => null,
}));
vi.mock('@core/features/agents/browser/components/agent-selector/agent-info-card', () => ({
  AgentInfoCard: () => null,
}));
vi.mock('@core/manifests/browser/modal-api', () => ({ useOpenModal: () => vi.fn() }));

it('只展示已添加的 MCP，并保留搜索、编辑、刷新和手动添加', async () => {
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const queryClient = new QueryClient();
  const openWireConnection = vi.fn(async () => {
    throw new Error('Unexpected Wire connection in MCP settings');
  });
  seedWireConnection(openWireConnection);

  try {
    root.render(
      <QueryClientProvider client={queryClient}>
        <ThemeProvider theme="emlight" onThemeChange={vi.fn()}>
          <Tooltip.Provider>
            <McpView />
          </Tooltip.Provider>
        </ThemeProvider>
      </QueryClientProvider>
    );

    const installed = page.getByRole('heading', { name: 'configured-server' });
    await expect.element(installed).toBeVisible();
    await expect.element(page.getByText('推荐', { exact: true })).not.toBeInTheDocument();

    const search = page.getByPlaceholder('搜索服务器…');
    await search.fill('unmatched');
    await expect.element(installed).not.toBeInTheDocument();
    await expect.element(page.getByText('No servers match your search.')).toBeVisible();
    await search.fill('CONFIGURED');
    await expect.element(installed).toBeVisible();
    await installed.click();
    const edit = page.getByRole('dialog', { name: 'Edit MCP Server' });
    await expect.element(edit.getByPlaceholder('https://mcp.example.com')).toHaveValue(server.url);
    await edit.getByRole('button', { name: /close/i }).click();
    await expect.element(edit).not.toBeInTheDocument();

    await page.getByRole('button', { name: '刷新服务器列表' }).click();
    expect(probeAll).toHaveBeenCalledOnce();

    await page.getByRole('button', { name: '添加 MCP 服务器' }).click();
    const add = page.getByRole('dialog', { name: 'Add Custom MCP Server' });
    await add.getByPlaceholder('my-server').fill('manual-server');
    await add.getByPlaceholder('npx', { exact: true }).fill('node');
    await add.getByRole('checkbox', { name: 'Codex' }).click();
    const confirmAdd = add.getByRole('button', { name: /^Add\b/ });
    await expect.element(confirmAdd).toBeEnabled();
    await confirmAdd.click();
    await expect.element(add).not.toBeInTheDocument();
    expect(saveServer).toHaveBeenCalledWith({
      host: LOCAL_HOST_REF,
      server: expect.objectContaining({
        name: 'manual-server',
        transport: 'stdio',
        command: 'node',
        providers: ['codex'],
      }),
    });
    // The installed list and its actions are mocked; no other domain should be queried.
    expect(openWireConnection).not.toHaveBeenCalled();
  } finally {
    root.unmount();
    queryClient.clear();
    resetWireConnection();
    host.remove();
  }
});
