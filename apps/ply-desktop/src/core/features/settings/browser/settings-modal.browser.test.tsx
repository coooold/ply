import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ModalHostTestProvider } from '@core/primitives/modals/react';
import { settingsModalDef } from './settings-modal';
import type { SettingsTabContextValue } from './settings-tab-context';

vi.mock('@ply/ui/react/primitives', async () => {
  const { createElement } = await import('react');
  return {
    Button: ({
      children,
      onClick,
      'aria-label': label,
    }: {
      children: ReactNode;
      onClick: () => void;
      'aria-label': string;
    }) => createElement('button', { 'aria-label': label, onClick }, children),
    Dialog: {
      Title: ({ children }: { children: ReactNode }) => createElement('h2', null, children),
    },
  };
});

vi.mock('./components/SettingsPage', async () => {
  const { useSettingsTab } = await import('./settings-tab-context');
  return {
    SettingsPage: ({
      tab,
      detail,
      presentation,
    }: SettingsTabContextValue & { presentation: string }) => {
      const settings = useSettingsTab();
      return (
        <>
          <output>{[tab, ...(detail ?? [])].join('/')}</output>
          <button type="button" onClick={() => settings.openDetail('project')}>
            打开详情
          </button>
          <button type="button" onClick={settings.closeDetail}>
            返回
          </button>
          <button type="button" onClick={() => settings.onTabChange('mcp')}>
            MCP
          </button>
          <span>{presentation}</span>
        </>
      );
    },
  };
});

beforeAll(() => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
});

describe('settings modal', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  it('navigates tabs and detail paths in the modal, then dismisses through its host', async () => {
    const dismiss = vi.fn();
    const SettingsModal = settingsModalDef.component;
    await act(async () => {
      root.render(
        <ModalHostTestProvider
          id="settingsModal"
          controller={{
            complete: vi.fn(),
            dismiss,
            setCloseGuard: vi.fn(),
            hasActiveCloseGuard: false,
          }}
        >
          <SettingsModal tab="system" detail={['machine']} />
        </ModalHostTestProvider>
      );
    });

    const location = host.querySelector('output');
    expect(host.querySelector('h2')?.textContent).toBe('设置');
    expect(host.textContent).toContain('modal');
    expect(location?.textContent).toBe('system/machine');
    const click = async (name: string) => {
      const button = [...host.querySelectorAll('button')].find(
        (element) => element.textContent === name || element.getAttribute('aria-label') === name
      );
      expect(button).toBeDefined();
      await act(async () => button?.click());
    };
    await click('打开详情');
    expect(location?.textContent).toBe('system/machine/project');
    await click('返回');
    expect(location?.textContent).toBe('system/machine');
    await click('MCP');
    expect(location?.textContent).toBe('mcp');
    expect(dismiss).not.toHaveBeenCalled();
    await click('关闭设置');
    expect(dismiss).toHaveBeenCalledOnce();
  });
});
