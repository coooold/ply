import '@ply/ui/style.css';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { createDefaultState } from '../api/model';
import { ProjectOrchestrationSettings } from '../contributions/browser/project-orchestration-settings';

const client = vi.hoisted(() => ({ load: vi.fn(), saveSettings: vi.fn() }));
vi.mock('../api/client', () => ({ getOrchestrationClient: async () => client }));
vi.mock(
  '@core/features/agents/api/browser/components/agent-selector/use-agent-availability',
  () => ({
    useAgentAvailability: () => [
      { agentId: 'codex', label: 'Codex' },
      { agentId: 'claude', label: 'Claude Code' },
    ],
  })
);
vi.mock('@core/features/agents/contributions/browser/agent-icon', () => ({
  AgentIcon: () => null,
}));
vi.mock('@core/features/conversations/api/browser/provider-preferences', () => ({
  useProviderSettings: () => ({ settings: { catalogs: [] } }),
}));
let root: Root;
let host: HTMLDivElement;
beforeEach(async () => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  client.load.mockReset().mockResolvedValue(createDefaultState());
  client.saveSettings.mockReset().mockResolvedValue(createDefaultState());
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<ProjectOrchestrationSettings projectId="project-a" />));
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});
const click = (name: string) =>
  act(async () => page.getByRole('button', { name, exact: true }).first().click());

it('previews branch formats for each template and includes a default for new templates', async () => {
  for (const prefix of ['feat', 'spec', 'fix']) {
    await expect.element(page.getByText(`YYMMDD-${prefix}-<slug>`, { exact: true })).toBeVisible();
  }
  await click('新增编排');
  await expect
    .element(page.getByRole('textbox', { name: '编排 JSON' }))
    .toHaveValue(expect.stringContaining('"branchPrefix": "task"'));
  await expect.element(page.getByText('branchPrefix', { exact: true })).toBeVisible();
  await expect
    .element(page.getByText('仅在重名时追加四位随机数字', { exact: false }))
    .toBeVisible();
});

it('saves and previews a custom template branch prefix', async () => {
  const state = createDefaultState();
  const custom = { ...state.templates[0], branchPrefix: 'feature-work' };
  const templates = [custom, ...state.templates.slice(1)];
  client.saveSettings.mockResolvedValue({ ...state, templates });
  await click('编辑编排文件');
  await act(async () =>
    page.getByRole('textbox', { name: '编排 JSON' }).fill(JSON.stringify(custom))
  );
  await click('保存项目配置');
  expect(client.saveSettings).toHaveBeenCalledWith({
    projectId: 'project-a',
    roles: state.roles,
    templates,
  });
  await expect.element(page.getByText('YYMMDD-feature-work-<slug>', { exact: true })).toBeVisible();
});

it('rejects cyclic workflow JSON without writing the project settings', async () => {
  const item = createDefaultState().templates[0];
  await click('编辑编排文件');
  const cycle = {
    ...item,
    steps: item.steps.map((s, i) => (i === 0 ? { ...s, deps: [s.id] } : s)),
  };
  await act(async () =>
    page.getByRole('textbox', { name: '编排 JSON' }).fill(JSON.stringify(cycle))
  );
  await click('保存项目配置');
  await expect.element(page.getByRole('alert')).toHaveTextContent('循环依赖');
  expect(client.saveSettings).not.toHaveBeenCalled();
});

it('saves a new role without submitting plans or overwriting templates', async () => {
  await click('Agent 类型');
  await click('新增类型');
  await act(async () => page.getByRole('textbox', { name: '类型名称' }).fill('安全检查'));
  await act(async () =>
    page.getByRole('textbox', { name: '项目提示词' }).fill('只读检查授权边界。')
  );
  await click('保存项目配置');
  expect(client.saveSettings).toHaveBeenCalledWith({
    projectId: 'project-a',
    roles: [
      ...createDefaultState().roles,
      { id: expect.any(String), name: '安全检查', prompt: '只读检查授权边界。', write: false },
    ],
    templates: createDefaultState().templates,
  });
});

it('保存项目 Agent 和模型，不把 Codex 推理参数带到其他 Agent', async () => {
  await click('编辑项目默认值');
  await act(async () => page.getByRole('radio', { name: 'Claude Code' }).click());
  await act(async () => page.getByLabelText('模型', { exact: true }).fill('sonnet'));
  await click('保存项目配置');
  expect(client.saveSettings).toHaveBeenCalledWith(
    expect.objectContaining({
      execution: { provider: 'claude', model: { key: 'model', value: 'sonnet' } },
    })
  );
});

it('要求显式替换移除的 Agent，新选择不会带入旧模型', async () => {
  const state = createDefaultState();
  client.load.mockResolvedValue({
    ...state,
    execution: { provider: 'qwen', model: { key: 'model', value: 'legacy' } },
  });
  // Mount a different project to read the legacy configuration.
  await act(async () => root.render(<ProjectOrchestrationSettings projectId="legacy-project" />));
  await click('编辑项目默认值');

  await expect
    .element(page.getByText('原代理 qwen 已不受支持，请选择 Codex 或 Claude Code。'))
    .toBeVisible();
  await expect.element(page.getByRole('radio', { name: 'Codex' })).not.toBeChecked();
  await expect.element(page.getByRole('radio', { name: 'Claude Code' })).not.toBeChecked();
  await expect.element(page.getByRole('button', { name: '保存项目配置' })).toBeDisabled();
  expect(client.saveSettings).not.toHaveBeenCalled();

  await act(async () => page.getByRole('radio', { name: 'Claude Code' }).click());
  await click('保存项目配置');

  expect(client.saveSettings).toHaveBeenCalledWith(
    expect.objectContaining({ execution: { provider: 'claude' } })
  );
});

it('只覆盖指定角色的推理强度', async () => {
  await click('Agent 类型');
  await click('编辑类型');
  await act(async () => page.getByRole('checkbox', { name: '继承项目执行配置' }).click());
  await act(async () => page.getByLabelText('推理强度', { exact: true }).fill('high'));
  await click('保存项目配置');
  const saved = client.saveSettings.mock.calls[0][0];
  expect(saved.roles[0].execution).toEqual({
    provider: 'codex',
    model: { key: 'model', value: 'gpt-6.2-sol' },
    effort: { key: 'reasoning_effort', value: 'high' },
  });
  expect(saved.roles.slice(1)).toEqual(createDefaultState().roles.slice(1));
  expect(saved).not.toHaveProperty('execution');
});
