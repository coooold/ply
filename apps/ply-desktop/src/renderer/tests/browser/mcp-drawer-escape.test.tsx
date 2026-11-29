import '@ply/ui/style.css';
import { LOCAL_HOST_REF } from '@ply/core/primitives/host/api';
import type { McpServer } from '@ply/core/primitives/mcp/api';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { McpDrawer } from '@core/features/mcp/browser/components/McpDrawer';
import { settingsScope } from '@core/features/settings/contributions/scopes';
import { COMMAND_CATALOG } from '@core/manifests/shared/command-catalog';
import { KeybindingService } from '@core/primitives/keybindings/browser/keybinding-service';
import { ThemeProvider } from '@core/primitives/theme/browser/theme-provider';
import type { ViewScopeImpl } from '@core/primitives/view-scopes/api';
import { scopes, type ViewScopeInstance } from '@core/primitives/view-scopes/browser';
import { ViewScopeInstanceProvider } from '@core/primitives/view-scopes/react';
import { KeybindingDispatcher } from '@renderer/lib/keybindings/keybinding-dispatcher';

vi.mock('@core/features/agents/contributions/browser/agent-icon', () => ({
  AgentIcon: () => null,
}));
vi.mock('@core/features/agents/browser/components/agent-selector/agent-info-card', () => ({
  AgentInfoCard: () => null,
}));

beforeAll(() => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
});

describe('MCP drawer Escape routing', () => {
  let host: HTMLDivElement;
  let root: Root;
  let settingsInstance: ViewScopeInstance;
  let detachKeybindings: () => void;

  async function saveEdit(
    server: McpServer,
    onSave: (saved: McpServer) => Promise<void>
  ): Promise<void> {
    await act(async () => {
      root.render(
        <ThemeProvider theme="emlight" onThemeChange={vi.fn()}>
          <McpDrawer
            open
            mode={{ type: 'edit', server }}
            host={LOCAL_HOST_REF}
            providers={[]}
            onOpenChange={vi.fn()}
            onSave={onSave}
          />
        </ThemeProvider>
      );
    });

    const sheet = document.querySelector<HTMLElement>('[data-slot="sheet-content"]');
    const save = [...(sheet?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find((button) =>
      button.textContent?.includes('Save')
    );
    expect(save).toBeDefined();
    await act(async () => save!.click());
  }

  beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    detachKeybindings?.();
    await act(async () => root.unmount());
    settingsInstance?.dispose();
    host.remove();
  });

  it('closes only the drawer when Escape is pressed inside it', async () => {
    const closeSettings = vi.fn();
    const onOpenChange = vi.fn();
    settingsInstance = scopes.instantiate(settingsScope(), {
      impl: {
        'settings.close': () => ({ execute: closeSettings }),
      } satisfies ViewScopeImpl<typeof settingsScope>,
    });
    scopes.activate(settingsInstance);
    const dispatcher = new KeybindingDispatcher(
      new KeybindingService(COMMAND_CATALOG.defs, { os: 'linux' }),
      scopes,
      { os: 'linux' }
    );
    detachKeybindings = dispatcher.attach(window);

    await act(async () => {
      root.render(
        <ThemeProvider theme="emlight" onThemeChange={vi.fn()}>
          <ViewScopeInstanceProvider instance={settingsInstance}>
            <McpDrawer
              open
              mode={{ type: 'add-custom' }}
              host={LOCAL_HOST_REF}
              providers={[]}
              onOpenChange={onOpenChange}
              onSave={vi.fn(async () => undefined)}
            />
          </ViewScopeInstanceProvider>
        </ThemeProvider>
      );
    });

    const sheet = document.querySelector<HTMLElement>('[data-slot="sheet-content"]');
    const input = sheet?.querySelector<HTMLInputElement>('input');
    expect(sheet).not.toBeNull();
    expect(input).not.toBeNull();

    await act(async () => {
      input!.focus();
      input!.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Escape',
          code: 'Escape',
          bubbles: true,
          cancelable: true,
        })
      );
    });

    expect(closeSettings).not.toHaveBeenCalled();
    expect(onOpenChange).toHaveBeenCalledOnce();
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('lets installed agents be checked directly and omits previously supported providers', async () => {
    const onSave = vi.fn(async (_server: McpServer) => undefined);
    const server: McpServer = {
      name: 'local',
      transport: 'stdio',
      command: 'node',
      providers: ['codex', 'qwen'],
    };

    await act(async () =>
      root.render(
        <ThemeProvider theme="emlight" onThemeChange={vi.fn()}>
          <McpDrawer
            open
            mode={{ type: 'edit', server }}
            host={LOCAL_HOST_REF}
            providers={[
              { id: 'codex', name: 'Codex', installed: true },
              { id: 'claude', name: 'Claude Code', installed: true },
              { id: 'qwen', name: 'Qwen Code', installed: true },
            ]}
            onOpenChange={vi.fn()}
            onSave={onSave}
          />
        </ThemeProvider>
      )
    );

    await expect.element(page.getByRole('checkbox', { name: 'Codex' })).toBeChecked();
    await expect.element(page.getByRole('checkbox', { name: 'Qwen Code' })).not.toBeInTheDocument();
    await act(async () => page.getByRole('checkbox', { name: 'Claude Code' }).click());
    await expect.element(page.getByRole('checkbox', { name: 'Claude Code' })).toBeChecked();
    await act(async () => page.getByRole('button', { name: /^Save\b/ }).click());

    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({ providers: ['codex', 'claude'] })
    );
  });

  it('preserves hidden stdio settings when saving an edit', async () => {
    const onSave = vi.fn(async (_server: McpServer) => undefined);
    const server: McpServer = {
      name: 'local',
      transport: 'stdio',
      command: 'node',
      enabled: false,
      cwd: '/srv/mcp',
      timeout: 60_000,
      providers: ['codex'],
    };

    await saveEdit(server, onSave);

    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        enabled: false,
        cwd: '/srv/mcp',
        timeout: 60_000,
      })
    );
  });

  it('preserves hidden OAuth settings when saving an HTTP edit', async () => {
    const onSave = vi.fn(async (_server: McpServer) => undefined);
    const server: McpServer = {
      name: 'docs',
      transport: 'http',
      url: 'https://example.com/mcp',
      oauth: {},
      providers: ['codex'],
    };

    await saveEdit(server, onSave);

    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ oauth: {} }));
  });
});
