import '@ply/ui/style.css';
import '@renderer/index.css';
import { Tooltip } from '@ply/ui/react/primitives';
import { act, Fragment, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import {
  useWorkspaceLayoutContext,
  WorkspaceLayoutContextProvider,
} from '@core/features/workbench/contributions/browser/layout-provider';
import { Workspace } from '@renderer/app/workspace';

const toolLabels = ['需求', '项目', '文件'] as const;
type ToolLabel = (typeof toolLabels)[number];
const dockSelector = '[data-panel][id^="workspace-left"]';

const fixtures = vi.hoisted(() => ({
  navigate: vi.fn(),
  openCommandPalette: vi.fn(),
  openAutomations: vi.fn(),
  openSettings: vi.fn(),
  addProject: vi.fn(),
  sidebarRows: [] as { kind: 'project'; projectId: string }[],
  files: null as ReactNode,
  appSpace: {},
  navigation: { onDidNavigate: { subscribe: () => () => {} } },
}));

vi.mock('@core/primitives/navigation/browser/navigation-hooks', () => ({
  isCurrentView: (currentView: string, target: string) => currentView === target,
  useNavigate: () => ({ navigate: fixtures.navigate }),
  useWorkspaceSlots: () => ({
    currentView: 'task',
    WrapView: Fragment,
    TitlebarSlot,
    SidebarSlot,
    MainPanel,
  }),
  useWorkspaceViewParams: () => ({ params: {} }),
  useViewParams: ({ id }: { id: string }) =>
    id === 'task' ? { projectId: 'project', taskId: 'task' } : undefined,
}));
vi.mock('@core/manifests/browser/modal-api', () => ({
  useOpenModal: (id: string) => {
    if (id === 'automationsModal') return fixtures.openAutomations;
    if (id === 'settingsModal') return fixtures.openSettings;
    return fixtures.openCommandPalette;
  },
}));
vi.mock('@core/features/tasks/api/browser/task-state/task-selectors', () => ({
  getTaskStore: () => undefined,
  getRegisteredTaskData: () => ({ workspaceId: 'workspace' }),
}));
vi.mock('@core/features/workbench/contributions/browser/app-stores', () => ({
  getSidebarStore: () => ({ sidebarRows: fixtures.sidebarRows, expandedProjectIds: new Set() }),
}));
vi.mock('@core/primitives/navigation/browser/navigation-selectors', () => ({
  getNavigation: () => fixtures.navigation,
}));
vi.mock('@core/primitives/mementos/browser', () => ({
  createLayoutStorage: () => ({ getItem: () => null, setItem: () => {} }),
}));
vi.mock('@core/primitives/mementos/react', () => ({
  useSubjectSpace: () => fixtures.appSpace,
}));
vi.mock('@core/features/workbench/browser/window-scope', () => ({
  WindowScope: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('@core/features/conversations/api/browser/conversation-selectors', () => ({
  getConversationsForTask: () => undefined,
}));
vi.mock('@core/features/workbench/api/browser/task-composition-selectors', () => ({
  getTaskComposition: () => undefined,
}));
vi.mock('@core/primitives/theme/browser', () => ({ useTheme: () => undefined }));
vi.mock('@renderer/lib/keybindings', () => ({
  BrowserShortcutForwarding: () => null,
  KeybindingDispatcherMount: () => null,
}));
vi.mock('@core/features/updates/contributions/app-stores', () => ({
  getUpdateStore: () => ({ hasUpdate: false, currentVersion: '9.8.7' }),
}));
vi.mock('@core/primitives/keybindings/browser/shortcut', () => ({
  BoundShortcut: () => <kbd>⌘</kbd>,
}));
vi.mock('@core/features/workbench/browser/sidebar/sidebar-space', () => ({
  SidebarSpace: () => null,
}));
vi.mock('@core/features/workbench/browser/sidebar/pinned-task-list', () => ({
  SidebarPinnedTaskList: () => null,
}));
vi.mock('@core/features/workbench/browser/sidebar/projects-group-label', () => ({
  ProjectToolWindowActions: () => (
    <button type="button" aria-label="添加项目" onClick={fixtures.addProject} />
  ),
}));
vi.mock('@core/features/workbench/browser/sidebar/project-item', () => ({
  SidebarProjectItem: ({ projectId }: { projectId: string }) => <div>{projectId}</div>,
}));
vi.mock('@core/features/workbench/browser/sidebar/task-item', () => ({
  SidebarTaskItem: () => null,
}));
vi.mock('@core/features/workbench/browser/sidebar/use-sidebar-drop', () => ({
  useSidebarDrop: () => ({ isDragOver: false }),
}));
vi.mock('@core/features/orchestration/contributions/browser/requirements-tool-window', () => ({
  RequirementsToolWindow: () => <div data-testid="requirements-content">需求列表</div>,
  RequirementsToolWindowActions: () => null,
}));

function TitlebarSlot() {
  const { toggleLeftSidebar, showLeftToolWindow } = useWorkspaceLayoutContext();
  // The real title bar is out of scope; expose the same command through its slot.
  return (
    <>
      <button type="button" aria-label="切换左侧边栏" onClick={toggleLeftSidebar} />
      <button type="button" aria-label="打开文件工具" onClick={() => showLeftToolWindow('files')} />
    </>
  );
}
const SidebarSlot = () => fixtures.files;
const MainPanel = () => <div data-main-content="">任务内容</div>;

beforeAll(() => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
});

describe('LeftSidebar', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    fixtures.navigate.mockClear();
    fixtures.openCommandPalette.mockClear();
    fixtures.openAutomations.mockClear();
    fixtures.openSettings.mockClear();
    fixtures.addProject.mockClear();
    fixtures.files = <div data-testid="files-content">文件树</div>;
    fixtures.sidebarRows = Array.from({ length: 30 }, (_, index) => ({
      kind: 'project',
      projectId: `project-${index}`,
    }));
    host = document.createElement('div');
    host.style.cssText = 'width: 1200px; height: 600px;';
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  async function render() {
    await act(async () => {
      root.render(
        <Tooltip.Provider>
          <WorkspaceLayoutContextProvider>
            <Workspace />
          </WorkspaceLayoutContextProvider>
        </Tooltip.Provider>
      );
    });
  }

  function button(label: string) {
    const result = host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
    if (!result) throw new Error(`Missing toolbar button: ${label}`);
    return result;
  }

  async function click(label: string) {
    await act(async () => button(label).click());
  }

  function toolPanel(tool: ToolLabel) {
    return host.querySelector<HTMLElement>(`${dockSelector} section[aria-label="${tool}"]`);
  }

  function titleButton(tool: ToolLabel) {
    return toolPanel(tool)!.querySelector<HTMLButtonElement>('header button[aria-expanded]')!;
  }

  function expectOpenTools(...labels: ToolLabel[]) {
    for (const tool of toolLabels) {
      const pressed = labels.includes(tool);
      const toggle = button(tool);
      const panel = toolPanel(tool);
      expect(toggle.getAttribute('aria-pressed')).toBe(String(pressed));
      if (pressed) {
        expect(panel?.id).toBeTruthy();
        expect(toggle.getAttribute('aria-controls')).toBe(panel?.id);
      } else {
        expect(panel).toBeNull();
      }
    }
  }

  it('shows the three tool-window switches and existing actions in a single bottom row', async () => {
    await render();

    const actions = host.querySelector('[role="group"][aria-label="侧边栏快捷操作"]')!;
    const buttons = [...actions.querySelectorAll('button')];
    expect(buttons.map((button) => button.getAttribute('aria-label'))).toEqual([
      ...toolLabels,
      '搜索',
      '自动化',
      '设置',
    ]);
    for (const button of buttons) {
      expect(button.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
      expect(button.textContent).toBe('');
    }
    expect(host.textContent).not.toContain('9.8.7');

    const bounds = buttons.map((button) => button.getBoundingClientRect());
    const sidebar = host.getBoundingClientRect();
    const [first] = bounds;
    for (const [index, rect] of bounds.entries()) {
      expect(rect.top).toBe(first.top);
      if (index > 0) expect(bounds[index - 1].right).toBeLessThanOrEqual(rect.left);
    }
    expect(first.left - sidebar.left).toBeLessThan(32);
    expect(sidebar.bottom - first.bottom).toBeGreaterThanOrEqual(0);
    expect(sidebar.bottom - first.bottom).toBeLessThan(16);
  });

  it('opens search with the current workspace context and preserves the quick actions', async () => {
    await render();

    await click('搜索');
    await click('自动化');
    await click('设置');

    expect(fixtures.openCommandPalette).toHaveBeenCalledWith({
      projectId: 'project',
      taskId: 'task',
      workspaceId: 'workspace',
    });
    expect(fixtures.openAutomations).toHaveBeenCalledOnce();
    expect(fixtures.openSettings).toHaveBeenCalledOnce();
  });

  it('opens all three tools at once by default and stacks their content in order', async () => {
    await render();

    expectOpenTools(...toolLabels);
    const contentSelectors = [
      '[data-testid="requirements-content"]',
      '[data-sidebar-project-list]',
      '[data-testid="files-content"]',
    ];
    const rows = toolLabels.map((tool, index) => {
      const panel = toolPanel(tool)!;
      expect(
        panel.querySelector(contentSelectors[index])?.getBoundingClientRect().height
      ).toBeGreaterThan(0);
      return panel.getBoundingClientRect();
    });
    for (let index = 1; index < rows.length; index++) {
      expect(rows[index - 1].bottom).toBeLessThanOrEqual(rows[index].top);
    }
  });

  it.each(toolLabels)('collapses %s to its title without closing it', async (tool) => {
    await render();
    const panel = toolPanel(tool)!;
    const header = panel.querySelector('header')!;
    const title = titleButton(tool);
    const body = document.getElementById(title.getAttribute('aria-controls')!)!;
    const expandedHeight = panel.getBoundingClientRect().height;

    expect(title.getAttribute('aria-expanded')).toBe('true');
    expect(body.getBoundingClientRect().height).toBeGreaterThan(0);

    await act(async () => title.click());

    expectOpenTools(...toolLabels);
    expect(title.getAttribute('aria-expanded')).toBe('false');
    expect(body.getClientRects()).toHaveLength(0);
    expect(panel.getBoundingClientRect().height).toBe(header.getBoundingClientRect().height);
    expect(panel.getBoundingClientRect().height).toBeLessThan(expandedHeight);
    for (const other of toolLabels.filter((label) => label !== tool)) {
      expect(titleButton(other).getAttribute('aria-expanded')).toBe('true');
    }

    await act(async () => title.click());

    expect(title.getAttribute('aria-expanded')).toBe('true');
    expect(document.getElementById(body.id)).toBe(body);
    expect(body.getBoundingClientRect().height).toBeGreaterThan(0);
  });

  it('keeps the dock open when every tool is collapsed and restores the title-only layout', async () => {
    await render();

    for (const tool of toolLabels) {
      await act(async () => titleButton(tool).click());
    }
    expectOpenTools(...toolLabels);

    await click('切换左侧边栏');
    expect(host.querySelector('[aria-label="侧边栏快捷操作"]')).toBeNull();

    await click('切换左侧边栏');
    expectOpenTools(...toolLabels);
    for (const tool of toolLabels) {
      expect(titleButton(tool).getAttribute('aria-expanded')).toBe('false');
    }
  });

  it('supports keyboard activation of the focused title', async () => {
    await render();
    const title = titleButton('需求');
    title.focus();

    await act(async () => userEvent.keyboard('{Enter}'));
    expect(title.getAttribute('aria-expanded')).toBe('false');

    await act(async () => userEvent.keyboard(' '));
    expect(title.getAttribute('aria-expanded')).toBe('true');
  });

  it('expands the file tool for an explicit request before focusing a pending input', async () => {
    fixtures.files = <input aria-label="搜索文件" />;
    await render();
    const title = titleButton('文件');
    await act(async () => title.click());

    const focusInput = vi.fn((input: HTMLInputElement | null) => input?.focus());
    fixtures.files = <input aria-label="搜索文件" ref={focusInput} />;
    await render();
    expect(focusInput).not.toHaveBeenCalled();

    await click('打开文件工具');

    expectOpenTools(...toolLabels);
    expect(title.getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(host.querySelector('input[aria-label="搜索文件"]'));
  });

  it('keeps title actions usable while collapsed without toggling the window', async () => {
    await render();
    const title = titleButton('项目');
    await act(async () => title.click());

    await click('添加项目');

    expect(fixtures.addProject).toHaveBeenCalledOnce();
    expect(title.getAttribute('aria-expanded')).toBe('false');
  });

  it.each(toolLabels)('toggles the %s panel independently of the other tools', async (tool) => {
    await render();
    const others = toolLabels.filter((label) => label !== tool);
    const siblings = others.map((label) => ({ label, panel: toolPanel(label) }));
    const mainContent = host.querySelector('[data-main-content]');
    expect(mainContent).not.toBeNull();

    await click(tool);
    expectOpenTools(...others);
    for (const { label, panel } of siblings) expect(toolPanel(label)).toBe(panel);

    await click(tool);
    expectOpenTools(...toolLabels);
    for (const { label, panel } of siblings) expect(toolPanel(label)).toBe(panel);
    expect(host.querySelector('[data-main-content]')).toBe(mainContent);
    expect(fixtures.navigate).not.toHaveBeenCalled();
  });

  it('keeps the dock available after closing its last tool and reopens just the requested tool', async () => {
    await render();
    const toolbar = button('需求').parentElement;
    expectOpenTools(...toolLabels);

    await click('需求');
    await click('项目');
    expectOpenTools('文件');
    expect(host.querySelector(dockSelector)).not.toBeNull();

    await click('文件');
    expectOpenTools();
    expect(host.querySelector(dockSelector)).not.toBeNull();
    expect(button('需求').parentElement).toBe(toolbar);

    await click('需求');
    expectOpenTools('需求');
    expect(host.querySelector(dockSelector)).not.toBeNull();
    expect(fixtures.navigate).not.toHaveBeenCalled();
  });

  it('restores the previous tool combination when using the global dock toggle', async () => {
    await render();
    await click('项目');
    expectOpenTools('需求', '文件');

    await click('切换左侧边栏');
    expect(host.querySelector('[aria-label="侧边栏快捷操作"]')).toBeNull();
    expect(host.querySelector(dockSelector)).toBeNull();

    await click('切换左侧边栏');
    expectOpenTools('需求', '文件');
  });

  it('offers the file tool without an available workspace and updates when files become available', async () => {
    fixtures.files = null;
    await render();
    expectOpenTools(...toolLabels);

    const dock = host.querySelector(dockSelector);
    const hint = [...(dock?.querySelectorAll('p') ?? [])].find((paragraph) =>
      paragraph.textContent?.includes('选择项目或打开任务')
    );
    expect(hint).toBeDefined();
    expect(hint?.getClientRects().length).toBeGreaterThan(0);

    fixtures.files = <div data-testid="files-content">文件树</div>;
    await render();
    expectOpenTools(...toolLabels);
    expect(dock?.querySelector('[data-testid="files-content"]')).not.toBeNull();
    expect(hint?.getClientRects().length).toBe(0);
  });

  it('keeps long project lists scrollable when other tools are visible', async () => {
    await render();

    const list = host.querySelector<HTMLElement>('[data-sidebar-project-list]')!;
    expect(list.clientHeight).toBeGreaterThan(0);
    expect(list.scrollHeight).toBeGreaterThan(list.clientHeight);

    await act(async () => {
      list.scrollTop = 32;
    });
    expect(list.scrollTop).toBe(32);
  });

  it('scrolls the dock in a narrow, short window without moving the bottom toolbar', async () => {
    host.style.cssText = 'width: 720px; height: 220px;';
    await render();

    expectOpenTools(...toolLabels);
    const scrollArea = host.querySelector<HTMLElement>('[data-left-tool-windows]')!;
    const files = toolPanel('文件')!;
    const toolbarTop = button('文件').getBoundingClientRect().top;
    expect(scrollArea.clientHeight).toBeGreaterThan(0);
    expect(scrollArea.scrollHeight).toBeGreaterThan(scrollArea.clientHeight);
    expect(files.getBoundingClientRect().bottom).toBeGreaterThan(
      scrollArea.getBoundingClientRect().bottom
    );

    await act(async () => {
      scrollArea.scrollTop = scrollArea.scrollHeight;
    });

    expect(scrollArea.scrollTop).toBeGreaterThan(0);
    expect(files.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      scrollArea.getBoundingClientRect().bottom + 1
    );
    expect(button('文件').getBoundingClientRect().top).toBe(toolbarTop);
  });
});
