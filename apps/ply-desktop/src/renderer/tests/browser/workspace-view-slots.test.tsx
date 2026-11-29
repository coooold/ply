import { observable, runInAction } from 'mobx';
import { act, type ComponentType, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { modalStore } from '@core/primitives/modals/react/modal-store';

const navigationMocks = vi.hoisted(() => ({
  useWorkspaceSlots: vi.fn(),
  open: vi.fn(),
}));

vi.mock('@core/features/workbench/browser/sidebar/left-sidebar', () => ({
  LeftSidebar: () => <section data-workbench-sidebar />,
}));
vi.mock('@core/features/workbench/browser/sidebar/sidebar-primitives', () => ({
  SidebarFooterButton: ({ label, onClick }: { label: string; onClick: () => void }) => (
    <button type="button" onClick={onClick}>
      {label}
    </button>
  ),
}));
vi.mock('@core/features/workbench/browser/sidebar/sidebar-search-trigger', () => ({
  SidebarSearchTrigger: () => null,
}));
vi.mock('@core/features/workbench/contributions/browser/layout-provider', () => ({
  useWorkspaceLayoutContext: () => ({
    isLeftOpen: true,
    openLeftToolWindows: new Set(),
    toggleLeftToolWindow: vi.fn(),
  }),
}));
vi.mock('@core/features/workbench/browser/sidebar/sidebar-space', () => ({
  SidebarSpace: () => null,
}));
vi.mock('@core/features/conversations/api/browser/conversation-selectors', () => ({
  getConversationsForTask: () => ({ conversations: new Map([['owned', {}]]) }),
}));
vi.mock('@core/features/workbench/api/browser/task-composition-selectors', () => ({
  getTaskComposition: () => ({
    isPaneHydrated: readiness.get(),
    paneLayout: { open: navigationMocks.open },
  }),
}));
vi.mock('@core/features/workbench/browser/window-scope', () => ({
  WindowScope: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('@core/primitives/navigation/browser/navigation-hooks', () => ({
  useWorkspaceSlots: navigationMocks.useWorkspaceSlots,
  useWorkspaceViewParams: () => ({ params: {} }),
}));
vi.mock('@core/primitives/keybindings/browser/shortcut', () => ({ BoundShortcut: () => null }));
vi.mock('@core/primitives/theme/browser', () => ({ useTheme: () => undefined }));
vi.mock('@renderer/lib/keybindings', () => ({
  BrowserShortcutForwarding: () => null,
  KeybindingDispatcherMount: () => null,
}));
vi.mock('@renderer/lib/layout/workspace-layout', () => ({
  WorkspaceLayout: ({
    leftSidebar,
    mainContent,
    bottomBar,
  }: {
    leftSidebar: ReactNode;
    mainContent: ReactNode;
    bottomBar?: ReactNode;
  }) => (
    <>
      {leftSidebar}
      {mainContent}
      {bottomBar}
    </>
  ),
  WorkspaceContentLayout: ({
    titlebarSlot,
    mainPanel,
  }: {
    titlebarSlot: ReactNode;
    mainPanel: ReactNode;
  }) => (
    <>
      {titlebarSlot}
      {mainPanel}
    </>
  ),
}));
vi.mock('@ply/ui/react/primitives', () => ({ Toaster: () => null }));

import { Workspace } from '@renderer/app/workspace';

const readiness = observable.box(false);

type TestSlots = {
  WrapView: ComponentType<{ children: ReactNode }>;
  TitlebarSlot: ComponentType;
  SidebarSlot: ComponentType;
  MainPanel: ComponentType;
  currentView: string;
};

function slotsFor(view: string): TestSlots {
  return {
    WrapView: ({ children }) => <section data-wrapper={view}>{children}</section>,
    TitlebarSlot: () => <header data-titlebar={view} />,
    SidebarSlot: () => <aside data-task-files />,
    MainPanel: () => <main data-main={view} />,
    currentView: view,
  };
}

beforeAll(() => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
});

describe('Workspace active view composition', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    navigationMocks.useWorkspaceSlots.mockReset();
    navigationMocks.open.mockClear();
    readiness.set(false);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    for (const entry of modalStore.stack) {
      modalStore.dismissEntry(entry.key);
      modalStore.removeEntry(entry.key);
    }
    modalStore.consumePreviousFocus();
    host.remove();
  });

  it('renders the wrapper and slots from one navigation snapshot', async () => {
    navigationMocks.useWorkspaceSlots
      .mockReturnValueOnce(slotsFor('project'))
      .mockReturnValue(slotsFor('task'));

    await act(async () => root.render(<Workspace />));

    expect(host.querySelector('[data-wrapper="project"]')).not.toBeNull();
    expect(host.querySelector('[data-titlebar="project"]')).not.toBeNull();
    expect(host.querySelector('[data-main="project"]')).not.toBeNull();
    expect(host.querySelector('[aria-label="侧边栏快捷操作"]')).not.toBeNull();
    expect(navigationMocks.useWorkspaceSlots).toHaveBeenCalledOnce();
  });

  it.each([
    ['设置', 'settingsModal'],
    ['自动化', 'automationsModal'],
  ])('opens %s without replacing the active workbench view', async (label, modalId) => {
    navigationMocks.useWorkspaceSlots.mockReturnValue(slotsFor('task'));
    await act(async () => root.render(<Workspace />));

    const main = host.querySelector('[data-main="task"]');
    const button = Array.from(host.querySelectorAll('button')).find(
      (candidate) => candidate.textContent === label
    );
    expect(main).not.toBeNull();
    expect(button).toBeDefined();
    await act(async () => button?.click());

    expect(modalStore.activeModalId).toBe(modalId);
    expect(host.querySelector('[data-main="task"]')).toBe(main);
    expect(navigationMocks.useWorkspaceSlots).toHaveBeenCalledOnce();
  });

  it('renders only the task sidebar and opens its conversation once after hydration', async () => {
    const target = { projectId: 'project', taskId: 'task', conversationId: 'owned' };
    navigationMocks.useWorkspaceSlots.mockReturnValue(slotsFor('task'));

    await act(async () => root.render(<Workspace taskWindow={target} />));
    expect(host.querySelector('[data-task-files]')).not.toBeNull();
    expect(host.querySelector('[data-workbench-sidebar]')).toBeNull();
    expect(host.querySelector('[aria-label="侧边栏快捷操作"]')).toBeNull();
    expect(navigationMocks.open).not.toHaveBeenCalled();

    await act(async () => runInAction(() => readiness.set(true)));
    await act(async () => root.render(<Workspace taskWindow={target} />));
    expect(navigationMocks.open).toHaveBeenCalledExactlyOnceWith(
      'acp-chat',
      { conversationId: 'owned' },
      { preview: false }
    );
  });
});
