import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { RequirementsView } from './requirements-view';

const state = vi.hoisted(() => ({
  requirementId: 'shared',
  legacy: false,
  invalidateSubject: vi.fn(),
}));

vi.mock('@core/features/workbench/contributions/browser/BorderlessTitlebar', () => ({
  BorderlessTitlebar: ({ children }: { children: ReactNode }) => <header>{children}</header>,
}));
vi.mock('@core/primitives/navigation/browser/navigation-hooks', () => ({
  useCurrentViewParams: () => ({ params: { requirementId: state.requirementId } }),
}));
vi.mock('@core/primitives/navigation/browser/navigation-selectors', () => ({
  getNavigation: () => ({ invalidateSubject: state.invalidateSubject }),
}));
vi.mock('../../browser/workbench-workflow', () => ({
  WorkbenchWorkflow: ({
    requirementId,
    renderLegacy,
  }: {
    requirementId: string;
    renderLegacy: (projectId: string, requirementId: string) => ReactNode;
  }) =>
    state.legacy ? renderLegacy('removed-project', 'legacy-plan') : <p>工作流：{requirementId}</p>,
}));
vi.mock('./plan-board', () => ({
  PlanBoard: ({
    projectId,
    requirementId,
    onDeleted,
  }: {
    projectId: string;
    requirementId: string;
    onDeleted: () => void;
  }) => (
    <>
      <p>
        历史需求：{projectId}/{requirementId}
      </p>
      <button type="button" onClick={onDeleted}>
        模拟历史需求删除完成
      </button>
    </>
  ),
}));

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  state.legacy = false;
  state.invalidateSubject.mockClear();
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it('renders a requirement detail without a back-to-list control or a second intake entry', async () => {
  await act(async () => root.render(<RequirementsView />));
  await expect.element(page.getByText('工作流：shared')).toBeVisible();
  await expect.element(page.getByRole('button', { name: '返回需求列表' })).not.toBeInTheDocument();
  await expect.element(page.getByRole('button', { name: '提交需求' })).not.toBeInTheDocument();
});

it('keeps historical requirements readable even if the project was removed', async () => {
  state.legacy = true;
  await act(async () => root.render(<RequirementsView />));
  await expect.element(page.getByText('历史需求：removed-project/legacy-plan')).toBeVisible();
  await act(async () => page.getByRole('button', { name: '模拟历史需求删除完成' }).click());
  expect(state.invalidateSubject).toHaveBeenCalledExactlyOnceWith({
    kind: 'requirement',
    key: 'shared',
  });
});
