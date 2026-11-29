import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useProjectRequirements } from './use-project-requirements';

const mock = vi.hoisted(() => ({
  load: vi.fn(),
  stop: vi.fn(),
  subscribe:
    vi.fn<(_id: string, handlers: { onEvent(): void; onGap(): void }) => Promise<() => void>>(),
}));
vi.mock('../../api/client', () => ({
  getOrchestrationClient: async () => ({ ...mock, events: { subscribe: mock.subscribe } }),
}));

function Probe({ projectId }: { projectId: string }) {
  const query = useProjectRequirements(projectId);
  return (
    <>
      <output>{query.error?.message ?? query.data?.plans.length}</output>
      <button onClick={() => void query.refetch()}>重试</button>
    </>
  );
}

let cache: QueryClient, host: HTMLElement, root: Root;
async function render(projectId?: string) {
  await act(async () =>
    root.render(
      <QueryClientProvider client={cache}>
        {projectId && <Probe projectId={projectId} />}
      </QueryClientProvider>
    )
  );
}
beforeEach(() => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  vi.resetAllMocks();
  mock.load.mockResolvedValue({ plans: [] });
  mock.subscribe.mockResolvedValue(mock.stop);
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(async () => {
  await act(async () => root.unmount());
  cache.clear();
  host.remove();
});

it('refreshes the bound project on requirement events and stops the old subscription when switching', async () => {
  await render('project');
  await vi.waitFor(() => expect(cache.isFetching()).toBe(0));
  expect(mock.load).toHaveBeenCalledWith({ projectId: 'project' });
  const previous = mock.load.mock.calls.length;
  mock.load.mockResolvedValue({ plans: [{ id: 'new-requirement' }] });
  await act(async () => mock.subscribe.mock.calls[0][1].onEvent());
  await vi.waitFor(() => expect(mock.load.mock.calls.length).toBeGreaterThan(previous));
  await vi.waitFor(() => expect(host.querySelector('output')?.textContent).toBe('1'));

  await render('other-project');
  expect(mock.stop).toHaveBeenCalledOnce();
  await vi.waitFor(() => expect(mock.load).toHaveBeenCalledWith({ projectId: 'other-project' }));
});

it('retries a failed requirement read without a worktree dependency', async () => {
  mock.subscribe.mockRejectedValueOnce(new Error('事件不可用'));
  mock.load.mockRejectedValueOnce(new Error('读取失败'));
  await render('project');
  await vi.waitFor(() => expect(host.querySelector('output')?.textContent).toBe('读取失败'));
  await act(async () => host.querySelector('button')?.click());
  await vi.waitFor(() => expect(host.querySelector('output')?.textContent).toBe('0'));
  expect(mock.load).toHaveBeenCalledTimes(2);
});
