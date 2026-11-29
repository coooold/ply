import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { RequirementsView } from './requirements-view';

const state = vi.hoisted(() => ({
  requirementId: 'shared',
  legacy: false,
}));

vi.mock('@core/primitives/navigation/browser/navigation-hooks', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('@core/primitives/navigation/browser/navigation-hooks')
  >()),
  useCurrentViewParams: () => ({ params: { requirementId: state.requirementId } }),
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
vi.mock('./legacy-requirement', () => ({
  LegacyRequirement: ({
    projectId,
    requirementId,
  }: {
    projectId: string;
    requirementId: string;
  }) => (
    <p>
      历史需求：{projectId}/{requirementId}
    </p>
  ),
}));

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  state.legacy = false;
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
});
