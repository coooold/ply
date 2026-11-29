import { observable } from 'mobx';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProjectViewStore } from '@core/features/projects/browser/stores/project-view';
import type { ProjectViewState } from '@core/features/projects/contributions/mementos';
import type { MementoHandle } from '@core/primitives/mementos/browser';
import { ActiveProject } from './active-project';

const state = vi.hoisted(() => ({
  view: undefined as ProjectViewStore | undefined,
}));

vi.mock('@core/features/projects/api/browser/stores/project-selectors', () => ({
  asAvailableProject: () => ({ project: { id: 'project-1' } }),
  getProjectStore: () => ({}),
  getProjectViewStore: () => state.view,
}));

vi.mock('@core/primitives/navigation/browser/navigation-hooks', () => ({
  useCurrentViewParams: () => ({
    params: { projectId: 'project-1' },
  }),
}));

vi.mock('@core/features/projects/browser/components/task-view/project-task-area', () => ({
  ProjectTaskArea: () => <section aria-label="项目任务">Tasks panel</section>,
}));

beforeAll(() => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
});

describe('ActiveProject section state', () => {
  let host: HTMLDivElement;
  let root: Root;
  let handle: MementoHandle<ProjectViewState>;

  beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  it.each(['tasks', 'settings', 'pull-request'] as const)(
    'opens tasks without a section switcher for the saved %s view',
    async (savedView) => {
      handle = createHandle(savedView);
      state.view = new ProjectViewStore(handle);
      await act(async () => root.render(<ActiveProject />));
      expect(host.querySelector('section[aria-label="项目任务"]')?.textContent).toBe('Tasks panel');
      expect(host.querySelector('[role="tablist"], [role="tabpanel"]')).toBeNull();
    }
  );

  it('restores the old workspaces section inside tasks once, preserving other preferences', async () => {
    handle = createHandle('workspaces');
    handle.update((current) => ({ ...current, taskViewTab: 'archived', taskSortBy: 'unread' }));
    state.view = new ProjectViewStore(handle);
    await act(async () => root.render(<ActiveProject />));
    expect(host.querySelector('section[aria-label="项目任务"]')?.textContent).toBe('Tasks panel');
    expect(handle.value).toMatchObject({
      activeView: 'tasks',
      taskViewTab: 'archived',
      taskSortBy: 'unread',
    });

    await act(async () => root.render(null));
    await act(async () => root.render(<ActiveProject />));
    expect(host.querySelector('section[aria-label="项目任务"]')?.textContent).toBe('Tasks panel');
  });
});

function createHandle(activeView: ProjectViewState['activeView']): MementoHandle<ProjectViewState> {
  const value = observable.box<ProjectViewState>({
    version: '1',
    activeView,
    taskViewTab: 'active',
  });
  return {
    get value() {
      return value.get();
    },
    ready: Promise.resolve(),
    isPending: false,
    hasStoredValue: true,
    read: () => value.get(),
    update: (next) => {
      value.set(typeof next === 'function' ? next(value.get()) : next);
    },
    reset: async () => {},
    flush: async () => {},
    autoPersist: () => (() => {}) as ReturnType<MementoHandle<ProjectViewState>['autoPersist']>,
    dispose: async () => {},
  };
}
