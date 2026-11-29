import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TaskListEmptyState } from '@core/features/projects/browser/components/task-view/task-list-empty-state';

const state = vi.hoisted(() => ({ openTaskModal: vi.fn(), enabled: true }));

vi.mock('@core/features/projects/contributions/browser/project-availability-ui', () => ({
  projectAvailabilityUiContribution: {
    getLiveActionDisabledReason: () => '主机不可用',
  },
}));
vi.mock('@core/features/tasks/api/browser/task-state/task-selectors', () => ({
  taskHostActionAvailability: () => ({ kind: state.enabled ? 'enabled' : 'disabled' }),
}));
vi.mock('@core/manifests/browser/modal-api', () => ({
  useOpenModal: () => state.openTaskModal,
}));

describe('TaskListEmptyState', () => {
  let dom: JSDOM;
  let root: Root;
  let container: HTMLDivElement;

  beforeEach(() => {
    state.enabled = true;
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'http://localhost',
    });
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('window', dom.window);
    vi.stubGlobal('document', dom.window.document);
    vi.stubGlobal('HTMLElement', dom.window.HTMLElement);
    vi.stubGlobal('Element', dom.window.Element);
    vi.stubGlobal('Node', dom.window.Node);
    vi.stubGlobal('Event', dom.window.Event);
    container = dom.window.document.getElementById('root') as HTMLDivElement;
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    vi.unstubAllGlobals();
    vi.clearAllMocks();
    dom.window.close();
  });

  it('opens ordinary task creation from a branch for the current project', async () => {
    await act(async () => root.render(React.createElement(TaskListEmptyState, { projectId: 'p' })));
    expect(container.querySelector('h2')?.textContent).toBe('暂无未归档任务');
    const actions = Array.from(container.querySelectorAll<HTMLButtonElement>('button[aria-label]'));
    expect(actions.map((button) => button.getAttribute('aria-label'))).toEqual(['从分支创建任务']);
    await act(async () => actions[0]?.click());
    expect(state.openTaskModal).toHaveBeenCalledExactlyOnceWith({
      projectId: 'p',
      strategy: 'from-branch',
    });
  });

  it('explains why task creation is disabled when the host is unavailable', async () => {
    state.enabled = false;
    await act(async () => root.render(React.createElement(TaskListEmptyState, { projectId: 'p' })));
    const action = container.querySelector<HTMLButtonElement>(
      'button[aria-label="从分支创建任务"]'
    );
    expect(container.textContent).toContain('主机不可用');
    expect(action?.disabled).toBe(true);
    action?.click();
    expect(state.openTaskModal).not.toHaveBeenCalled();
  });
});
