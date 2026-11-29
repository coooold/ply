import '@tooling/vitest/desktop-styles';
import { observable, runInAction } from 'mobx';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProjectContextErrorPanel, ProjectMainPanel } from './main-panel';

const panelState = vi.hoisted(() => ({
  kind: 'ready',
  repositoryReady: true,
  store: {
    id: 'project-1',
    name: 'ply',
    context: undefined as
      | undefined
      | {
          kind: 'failed';
          error: {
            type: 'context-initialization-failed';
            stage: 'memento';
            message: string;
          };
        },
  },
}));

const hasTabs = observable.box(false);
const projectWorkbench = {
  get hasTabs() {
    return hasTabs.get();
  },
  setViewActive: vi.fn(),
  paneLayout: {},
  storage: {},
  conversations: { conversations: new Map() },
};

vi.mock('@core/features/projects/contributions/project-stores', () => ({
  projectWorkbenchToken: Symbol('projects.workbench'),
}));

vi.mock('@core/features/conversations/contributions/browser/create-conversation-button', () => ({
  CreateConversationButton: ({ taskId }: { taskId: string | null }) => (
    <button type="button" data-project-conversation={taskId === null}>
      新建对话
    </button>
  ),
  PaneNewConversationButton: ({ taskId }: { taskId: string | null }) => (
    <button type="button" data-project-conversation={taskId === null}>
      新建对话
    </button>
  ),
}));

vi.mock('@core/features/workbench/contributions/browser/tabs/workbench-pane-layout', () => ({
  WorkbenchPaneLayout: ({
    paneLayout,
    storage,
    trailingSlot,
  }: {
    paneLayout: unknown;
    storage: unknown;
    trailingSlot: ReactNode;
  }) => (
    <div
      data-shared-workbench={
        paneLayout === projectWorkbench.paneLayout && storage === projectWorkbench.storage
      }
    >
      {trailingSlot}
    </div>
  ),
}));

vi.mock('@core/features/projects/api/browser/stores/project-selectors', () => ({
  asAvailableProject: () => ({
    project: { type: 'local', path: '/project' },
    host: { state: { kind: 'ready' } },
    get: () => projectWorkbench,
  }),
  getProjectManagerStore: () => ({ hydrateProjectContext: vi.fn() }),
  getProjectStore: () => panelState.store,
  projectDisplayName: () => 'ply',
  projectViewKind: () => panelState.kind,
}));

vi.mock('@core/features/projects/contributions/browser/use-confirm-delete-project', () => ({
  useConfirmDeleteProject: () => vi.fn(),
}));

vi.mock('@core/features/workbench/contributions/browser/layout-provider', () => ({
  useWorkspaceLayoutContext: () => ({ isLeftOpen: true, toggleLeftSidebar: vi.fn() }),
}));

vi.mock('@core/primitives/navigation/browser/navigation-hooks', () => ({
  useCurrentViewParams: () => ({ params: { projectId: 'project-1' } }),
  useNavigate: () => ({ navigate: vi.fn() }),
}));

vi.mock('./project-header', () => ({
  ProjectHeader: () => <header data-layout-part="header">ply</header>,
}));

vi.mock('@core/features/projects/contributions/browser/project-availability-boundary', () => ({
  ProjectAvailabilityBoundary: ({ children }: { children: ReactNode }) => (
    <>
      <section role="status" data-layout-part="banner">
        Offline
      </section>
      {children}
    </>
  ),
}));

vi.mock('./active-project', () => ({
  ActiveProject: ({
    renderPage,
  }: {
    renderPage?: (content: ReactNode, repositoryHeader?: ReactNode) => ReactNode;
  }) => {
    const panel = (
      <main data-layout-part="panel" className="min-h-72 flex-1">
        Panel
      </main>
    );
    const repositoryHeader = panelState.repositoryReady ? (
      <div data-slot="repository-summary-bar">仓库概览</div>
    ) : undefined;
    return renderPage ? renderPage(panel, repositoryHeader) : panel;
  },
}));

beforeAll(() => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
});

describe('ProjectContextErrorPanel', () => {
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

  it('offers context recovery and error details without Host connection actions', async () => {
    const onRetry = vi.fn();
    const onRemove = vi.fn();
    await act(async () => {
      root.render(
        <ProjectContextErrorPanel
          error={{
            type: 'context-initialization-failed',
            stage: 'memento',
            message: 'raw internal failure',
          }}
          onRetry={onRetry}
          onRemove={onRemove}
        />
      );
    });

    const buttons = Array.from(host.querySelectorAll('button'));
    expect(buttons.map((button) => button.textContent)).toEqual([
      '重试',
      '移除项目',
      'Error details',
    ]);
    expect(host.textContent).not.toContain('Connect');
    expect(host.textContent).not.toContain('raw internal failure');

    await act(async () => buttons[0]?.click());
    await act(async () => buttons[1]?.click());
    expect(onRetry).toHaveBeenCalledOnce();
    expect(onRemove).toHaveBeenCalledOnce();
  });

  it('makes the context initialization error inspectable', async () => {
    await act(async () => {
      root.render(
        <ProjectContextErrorPanel
          error={{
            type: 'context-initialization-failed',
            stage: 'memento',
            message: 'Saved state could not be read: permission denied',
          }}
          onRetry={vi.fn()}
          onRemove={vi.fn()}
        />
      );
    });

    expect(document.body.textContent).not.toContain('permission denied');
    const details = [...host.querySelectorAll('button')].find(
      (button) => button.textContent === 'Error details'
    );
    expect(details).toBeDefined();
    await act(async () => details?.click());
    expect(document.querySelector('[data-slot="popover-content"]')?.textContent).toContain(
      'Saved state could not be read: permission denied'
    );
  });
});

describe('ProjectMainPanel layout', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    panelState.kind = 'ready';
    runInAction(() => hasTabs.set(false));
    panelState.repositoryReady = true;
    panelState.store.context = undefined;
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  it('mounts the shared workbench and keeps the project conversation entry available', async () => {
    await act(async () => root.render(<ProjectMainPanel />));
    expect(host.querySelector('[data-project-page-content]')).not.toBeNull();
    expect(host.querySelector('[data-project-conversation="true"]')).not.toBeNull();

    await act(async () => runInAction(() => hasTabs.set(true)));
    const layout = host.querySelector('[data-shared-workbench="true"]');
    expect(layout).not.toBeNull();
    expect(layout?.querySelector('[data-project-conversation="true"]')).not.toBeNull();
    expect(host.querySelector('[data-project-page-content]')).toBeNull();

    await act(async () => runInAction(() => hasTabs.set(false)));
    expect(host.querySelector('[data-shared-workbench]')).toBeNull();
    expect(host.querySelector('[data-project-page-content]')).not.toBeNull();
  });

  it('keeps the header, banner, and panel in reading order', async () => {
    await act(async () => root.render(<ProjectMainPanel />));

    const scroller = host.querySelector('[data-project-page-scroll]');
    const content = host.querySelector('[data-project-page-content]');
    expect(scroller?.classList.contains('overflow-y-auto')).toBe(true);
    expect(content?.querySelectorAll('[data-layout-part]')).toHaveLength(3);
    expect(host.querySelector('[data-borderless-titlebar]')).not.toBeNull();
    expect(
      [...host.querySelectorAll('[data-layout-part]')].map((element) =>
        element.getAttribute('data-layout-part')
      )
    ).toEqual(['header', 'banner', 'panel']);
  });

  it('keeps the only repository overview in the top titlebar while the project body scrolls', async () => {
    host.style.cssText = 'display:flex;width:600px;height:250px';
    await act(async () => root.render(<ProjectMainPanel />));

    const titlebars = host.querySelectorAll('[data-borderless-titlebar]');
    const summaries = host.querySelectorAll('[data-slot="repository-summary-bar"]');
    expect(titlebars).toHaveLength(1);
    expect(summaries).toHaveLength(1);
    const [titlebar] = titlebars;
    const [summary] = summaries;
    const scroller = host.querySelector<HTMLElement>('[data-project-page-scroll]');
    const panel = host.querySelector('[data-layout-part="panel"]');
    if (!titlebar || !summary || !scroller || !panel) throw new Error('Expected project layout');
    expect(titlebar.contains(summary)).toBe(true);
    expect(scroller.contains(summary)).toBe(false);
    expect(titlebar.nextElementSibling).toBe(scroller);

    const titlebarBounds = titlebar.getBoundingClientRect();
    const summaryTop = summary.getBoundingClientRect().top;
    const panelTop = panel.getBoundingClientRect().top;
    expect(titlebarBounds.top).toBe(host.getBoundingClientRect().top);
    expect(titlebarBounds.height).toBe(40);
    expect(scroller.getBoundingClientRect().top).toBe(titlebarBounds.bottom);

    scroller.scrollTop = 72;
    expect(scroller.scrollTop).toBeGreaterThan(0);
    expect(panel.getBoundingClientRect().top).toBeLessThan(panelTop);
    expect(titlebar.getBoundingClientRect().top).toBe(titlebarBounds.top);
    expect(summary.getBoundingClientRect().top).toBe(summaryTop);
  });

  it('reserves the titlebar before the repository overview is available', async () => {
    host.style.cssText = 'display:flex;width:600px;height:640px';
    panelState.repositoryReady = false;
    await act(async () => root.render(<ProjectMainPanel />));

    const scroller = host.querySelector<HTMLElement>('[data-project-page-scroll]');
    const titlebar = host.querySelector('[data-borderless-titlebar]');
    expect(titlebar?.getBoundingClientRect().height).toBe(40);
    expect(scroller?.getBoundingClientRect().top).toBe(titlebar?.getBoundingClientRect().bottom);
    expect(host.querySelector('[data-slot="repository-summary-bar"]')).toBeNull();
  });

  it('uses its container height and scrolls the shell only when the panel has no room', async () => {
    host.style.cssText = 'display:flex;width:600px;height:640px';
    await act(async () => root.render(<ProjectMainPanel />));

    const scroller = host.querySelector<HTMLElement>('[data-project-page-scroll]')!;
    const panel = host.querySelector<HTMLElement>('[data-layout-part="panel"]')!;
    expect(scroller.clientHeight).toBe(600);
    expect(scroller.scrollHeight).toBe(600);
    expect(panel.clientHeight).toBeGreaterThan(288);

    host.style.height = '250px';
    expect(scroller.clientHeight).toBe(210);
    expect(scroller.scrollHeight).toBeGreaterThan(scroller.clientHeight);
    expect(panel.clientHeight).toBe(288);
  });

  it('lets project content fill the available width without the old width cap', async () => {
    await act(async () => root.render(<ProjectMainPanel />));

    const content = host.querySelector('[data-project-page-content]');
    expect(content?.classList.contains('w-full')).toBe(true);
    expect(content?.classList.contains('max-w-4xl')).toBe(false);
  });

  it.each([
    ['hydrating', '正在加载项目'],
    ['context_error', '无法加载项目'],
  ])('retains in-page Project identity for the %s state', async (kind, message) => {
    panelState.kind = kind;
    panelState.store.context =
      kind === 'context_error'
        ? {
            kind: 'failed',
            error: {
              type: 'context-initialization-failed',
              stage: 'memento',
              message: 'raw internal failure',
            },
          }
        : undefined;

    await act(async () => root.render(<ProjectMainPanel />));

    expect(host.querySelector('[data-layout-part="header"]')?.textContent).toBe('ply');
    expect(host.textContent).toContain(message);
    expect(host.querySelector('[data-project-page-scroll]')).not.toBeNull();
    expect(host.querySelector('[data-slot="repository-summary-bar"]')).toBeNull();
  });
});
