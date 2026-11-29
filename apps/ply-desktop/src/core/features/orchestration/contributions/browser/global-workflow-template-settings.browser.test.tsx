import '@ply/ui/style.css';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { GlobalWorkflowTemplateSettings } from './global-workflow-template-settings';

const client = vi.hoisted(() => ({
  workbenchTemplates: vi.fn(),
  workbenchPublishTemplate: vi.fn(),
}));
vi.mock('../../api/client', () => ({ getOrchestrationClient: async () => client }));

const template = {
  id: 'workflow',
  title: '研发流程',
  version: 3,
  definition: { id: 'workflow', title: '研发流程', version: 3, nodes: [] },
};

let host: HTMLDivElement, root: Root, cache: QueryClient;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.resetAllMocks();
  client.workbenchTemplates.mockResolvedValue([template]);
  client.workbenchPublishTemplate.mockResolvedValue({
    ...template,
    title: '研发流程 2',
    version: 4,
  });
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
        <GlobalWorkflowTemplateSettings />
      </QueryClientProvider>
    )
  );
}

it('publishes a new template version against the edited base version', async () => {
  await render();
  await act(async () => {
    await page.getByRole('button', { name: '编辑 研发流程' }).click();
    await page.getByRole('textbox', { name: '模板名称' }).fill('研发流程 2');
    await page.getByRole('button', { name: '发布模板版本' }).click();
  });
  expect(client.workbenchPublishTemplate).toHaveBeenCalledWith({
    id: 'workflow',
    title: '研发流程 2',
    expectedVersion: 3,
    definition: { id: 'workflow', title: '研发流程 2', version: 4, nodes: [] },
  });
  await expect
    .element(page.getByText('已有需求仍使用各自锁定的版本', { exact: false }))
    .toBeVisible();
});

it('copies a template as a new identity and does not submit malformed JSON', async () => {
  await render();
  const publish = page.getByRole('button', { name: '发布模板版本' });
  const definition = page.getByRole('textbox', { name: '工作流模板 JSON' });
  await act(async () => {
    await page.getByRole('button', { name: '复制 研发流程' }).click();
    await definition.fill('{"nodes":');
    await publish.click();
  });
  await expect.element(page.getByRole('alert')).toHaveTextContent('JSON 格式有误');
  expect(client.workbenchPublishTemplate).not.toHaveBeenCalled();

  await act(async () => {
    await definition.fill('{"nodes":[]}');
    await publish.click();
  });
  const request = client.workbenchPublishTemplate.mock.calls[0][0];
  expect(request.expectedVersion).toBe(0);
  expect(request.id).not.toBe('workflow');
  expect(request.definition).toEqual({
    id: request.id,
    title: '研发流程（副本）',
    version: 1,
    nodes: [],
  });
});
