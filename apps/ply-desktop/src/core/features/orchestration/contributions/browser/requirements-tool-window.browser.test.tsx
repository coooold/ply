import '@ply/ui/style.css';
import { Tooltip } from '@ply/ui/react/primitives';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { requirementsViewDef } from '../views';
import { RequirementsToolWindow, RequirementsToolWindowActions } from './requirements-tool-window';

const mock = vi.hoisted(() => ({
  navigate: vi.fn(),
  openModal: vi.fn(),
  list: vi.fn(),
  subscribe: vi.fn<(_key: string, handlers: { onEvent: () => void }) => Promise<() => void>>(),
  currentRef: { viewId: 'home', params: {} },
}));

vi.mock('../../api/client', () => ({
  getOrchestrationClient: async () => ({
    workbenchList: mock.list,
    events: { subscribe: mock.subscribe },
  }),
}));
vi.mock('@core/primitives/navigation/browser/navigation-hooks', () => ({
  useNavigate: () => ({ navigate: mock.navigate }),
}));
vi.mock('@core/primitives/navigation/browser/navigation-selectors', () => ({
  getNavigation: () => ({ currentRef: mock.currentRef }),
}));
vi.mock('@core/manifests/browser/modal-api', () => ({
  useOpenModal: (id: string) => (props: unknown) => mock.openModal(id, props),
}));
vi.mock('@core/features/projects/api/browser/stores/project-selectors', () => ({
  getProjectStore: (id: string) => ({ name: id === 'api' ? '订单 API' : '订单 Web' }),
  projectDisplayName: ({ name }: { name: string }) => name,
}));

const active = {
  id: 'cancel-order',
  title: '取消订单',
  status: 'in-progress',
  stage: '需求分析',
  projects: [{ projectId: 'api' }, { projectId: 'web' }],
};
const archived = {
  id: 'order-history',
  title: '订单历史',
  status: 'archived',
  stage: '已归档',
  projects: [{ projectId: 'api' }],
};

let host: HTMLDivElement, root: Root, cache: QueryClient;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.resetAllMocks();
  mock.list.mockResolvedValue([active, archived]);
  mock.subscribe.mockResolvedValue(() => {});
  mock.currentRef = { viewId: 'home', params: {} };
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(async () => {
  await act(async () => root.unmount());
  cache.clear();
  host.remove();
  vi.unstubAllGlobals();
});

async function render() {
  await act(async () =>
    root.render(
      <QueryClientProvider client={cache}>
        <Tooltip.Provider>
          <RequirementsToolWindowActions />
          <RequirementsToolWindow />
        </Tooltip.Provider>
      </QueryClientProvider>
    )
  );
}

it('filters all projects in the dock and navigates only after a specific requirement is selected', async () => {
  mock.currentRef = requirementsViewDef({ requirementId: active.id });
  await render();
  const activeFilter = page.getByRole('button', { name: '进行中', exact: true });
  const archivedFilter = page.getByRole('button', { name: '已归档', exact: true });
  const activeRow = page.getByRole('button', { name: /取消订单.*需求分析.*订单 API、订单 Web/ });
  const archivedRow = page.getByRole('button', { name: /订单历史.*已归档/ });
  await expect.element(activeFilter).toHaveAttribute('aria-pressed', 'true');
  await expect.element(activeRow).toHaveAttribute('aria-current', 'page');
  await expect.element(archivedRow).not.toBeInTheDocument();
  await expect
    .element(page.getByRole('button', { name: '打开需求工作台' }))
    .not.toBeInTheDocument();
  expect(mock.list).toHaveBeenCalledWith({ projectId: undefined });
  expect(mock.navigate).not.toHaveBeenCalled();

  await act(async () => archivedFilter.click());
  await expect.element(archivedFilter).toHaveAttribute('aria-pressed', 'true');
  await expect.element(activeRow).not.toBeInTheDocument();
  await expect.element(archivedRow).toBeVisible();
  expect(mock.navigate).not.toHaveBeenCalled();
  await act(async () => archivedRow.click());
  expect(mock.navigate).toHaveBeenCalledExactlyOnceWith(
    requirementsViewDef({ requirementId: archived.id })
  );
});

it('opens the existing intake from the dock toolbar without pinning a project or navigating', async () => {
  await render();
  await act(async () => page.getByRole('button', { name: '新增需求' }).click());
  expect(mock.openModal).toHaveBeenCalledExactlyOnceWith('requirementIntake', {});
  expect(mock.navigate).not.toHaveBeenCalled();
});

it('moves a newly archived requirement to the archived filter after a workflow event', async () => {
  mock.list.mockResolvedValue([active]);
  await render();
  const row = page.getByRole('button', { name: /取消订单/ });
  await expect.element(row).toBeVisible();
  await vi.waitFor(() => expect(mock.subscribe).toHaveBeenCalled());
  mock.list.mockResolvedValue([{ ...active, status: 'archived', stage: '已归档' }]);
  await act(async () => mock.subscribe.mock.calls[0]?.[1].onEvent());
  await expect.element(page.getByText('暂无进行中的需求。')).toBeVisible();
  await act(async () => page.getByRole('button', { name: '已归档', exact: true }).click());
  await expect.element(row).toBeVisible();
});
