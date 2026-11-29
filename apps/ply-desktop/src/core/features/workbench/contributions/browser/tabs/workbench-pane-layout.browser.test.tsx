import type { LayoutStorage } from '@ply/ui/react/primitives';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { TabProvider } from '@core/primitives/workbench-shell/browser/tabs/core/tab-provider';
import { createTabView } from '@core/primitives/workbench-shell/browser/tabs/tab-view-factory';
import { WorkbenchPaneLayout } from './workbench-pane-layout';

function createTestProvider(kind: 'file' | 'chat'): TabProvider {
  return {
    kind,
    resourceKey: () => kind,
    initialize: () => ({ dispose() {} }),
    dispose: (_entry, resource) => resource.dispose(),
    TabBarItem: ({ tab, host }) => (
      <button type="button" data-tab-kind={kind} onClick={() => host.setActiveTab(tab.tabId)}>
        {kind}
      </button>
    ),
    TabBarItemDragPreview: () => null,
    TabContent: () => <div data-content-kind={kind}>{kind} content</div>,
  };
}

const tabView = createTabView([createTestProvider('file'), createTestProvider('chat')]);

beforeAll(() => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
});

describe('WorkbenchPaneLayout', () => {
  let container: HTMLDivElement;
  let root: Root;
  let layout: ReturnType<typeof tabView.createPaneLayoutStore>;

  beforeEach(async () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    layout = tabView.createPaneLayoutStore({ viewId: 'test-project' });
    const entries = new Map<string, string>();
    const storage: LayoutStorage = {
      getItem: (key) => entries.get(key) ?? null,
      setItem: (key, value) => void entries.set(key, value),
    };
    await act(async () => {
      root.render(
        <WorkbenchPaneLayout
          paneLayout={layout}
          storage={storage}
          emptyState={<p>Select a file</p>}
          trailingSlot={<button type="button">New chat</button>}
        />
      );
    });
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    layout.dispose();
    container.remove();
  });

  it('shows and splits file and conversation tabs without task providers', async () => {
    expect(container.textContent).toContain('Select a file');
    await act(async () => {
      layout.open('file', {});
      layout.open('chat', {});
    });

    expect(container.querySelector('[data-tab-kind="chat"]')).not.toBeNull();
    expect(container.textContent).toContain('New chat');
    expect(layout.focusedPane.resolvedTabs.find((tab) => tab.isActive)?.kind).toBe('chat');

    const fileTab = container.querySelector<HTMLButtonElement>('[data-tab-kind="file"]');
    expect(fileTab).not.toBeNull();
    await act(async () => fileTab?.click());
    expect(layout.focusedPane.resolvedTabs.find((tab) => tab.isActive)?.kind).toBe('file');

    await act(async () => layout.splitRight());
    expect(layout.groups.map(({ pane }) => pane.resolvedTabs.map((tab) => tab.kind))).toEqual([
      ['chat'],
      ['file'],
    ]);
    expect(container.querySelectorAll('[data-tab-kind]')).toHaveLength(2);
  });
});
