import { DEFAULT_SKILL_HUB_URL } from '@ply/builtin-skills';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import type { SkillHubSkill, SkillHubState } from '@core/features/skills/api/skill-hub';
import { skillDetailModal } from '@core/features/skills/browser/components/SkillDetailModal';
import { SkillsPanel } from '@core/features/skills/contributions/browser/SkillsPanel';
import { modalStore } from '@core/primitives/modals/react/modal-store';
import { ThemeProvider } from '@core/primitives/theme/browser/theme-provider';
import type { UseRemoteModelStateResult } from '@core/primitives/wire/browser/use-remote-model-state';
import { ModalRenderer } from '@renderer/lib/modal/modal-renderer';

vi.mock('@core/manifests/browser/modal-catalog', () => ({
  modalCatalog: { byId: () => skillDetailModal },
}));

const mocks = vi.hoisted(() => ({
  configureSkillHub: vi.fn(),
  updateSkillHub: vi.fn(),
  useSkillHubLiveModel: vi.fn<() => UseRemoteModelStateResult<SkillHubState>>(),
}));

vi.mock('@core/features/skills/browser/client', () => ({
  getSkillsClient: async () => ({
    configureSkillHub: mocks.configureSkillHub,
    updateSkillHub: mocks.updateSkillHub,
  }),
}));
vi.mock('@core/features/skills/browser/live-model-hooks', () => ({
  useSkillHubLiveModel: mocks.useSkillHubLiveModel,
}));

const hubSkill: SkillHubSkill = {
  id: 'review-notes',
  displayName: '评审记录',
  description: '用于核对评审记录。',
  content: '用可验证的证据记录结论。\n\n![仓库图像](data:image/png;base64,AA)',
};

const otherHubSkill: SkillHubSkill = {
  id: 'handoff',
  displayName: '交接说明',
  description: '帮助接手者了解工作进度。',
  content: '先写清待处理事项。',
};

function makeHub(options: Partial<SkillHubState> = {}): UseRemoteModelStateResult<SkillHubState> {
  return {
    value: { url: DEFAULT_SKILL_HUB_URL, status: 'idle', skills: [], ...options },
    snapshot: undefined,
    status: 'live',
    ready: true,
    isLoading: false,
    error: undefined,
    refresh: async () => {},
  };
}

beforeAll(() => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
});

describe('SkillHub 设置', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.useSkillHubLiveModel.mockReturnValue(makeHub());
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => {
      modalStore.dismissAll();
      for (const entry of [...modalStore.stack]) modalStore.removeEntry(entry.key);
      root.unmount();
    });
    host.remove();
  });

  async function renderSettings() {
    await act(async () => {
      root.render(
        <ThemeProvider theme="emlight" onThemeChange={vi.fn()}>
          <SkillsPanel />
          <ModalRenderer />
        </ThemeProvider>
      );
    });
  }

  it('只显示 SkillHub 技能，本地筛选后可从键盘打开只读详情', async () => {
    mocks.useSkillHubLiveModel.mockReturnValue(
      makeHub({ status: 'ready', skills: [hubSkill, otherHubSkill] })
    );
    await renderSettings();

    const skills = page.getByRole('list', { name: 'SkillHub 技能' });
    const search = page.getByRole('searchbox', { name: '搜索技能' });
    await expect.element(skills.getByRole('button', { name: /^评审记录/ })).toBeVisible();
    await expect.element(skills.getByRole('button', { name: /^交接说明/ })).toBeVisible();
    await expect.element(page.getByText(/^(已安装|推荐|Skills\.sh)$/)).not.toBeInTheDocument();
    await expect.element(page.getByRole('button', { name: '新建技能' })).not.toBeInTheDocument();

    await act(async () => search.fill('工作进度'));
    await expect.element(skills.getByRole('button', { name: /^交接说明/ })).toBeVisible();
    await expect.element(skills.getByRole('button', { name: /^评审记录/ })).not.toBeInTheDocument();
    await act(async () => search.fill('No matching skill'));
    await expect.element(page.getByText('未找到匹配的技能。')).toBeVisible();
    await act(async () => search.fill('  REVIEW-NOTES  '));
    await expect.element(skills.getByRole('button', { name: /^交接说明/ })).not.toBeInTheDocument();

    const preview = skills.getByRole('button', { name: /^评审记录/ });
    await act(async () => {
      (search.element() as HTMLElement).focus();
      await userEvent.keyboard('{Tab}');
    });
    await expect.element(preview).toHaveFocus();
    await act(async () => userEvent.keyboard('{Enter}'));

    const dialog = page.getByRole('dialog', { name: '评审记录', exact: true });
    await expect.element(dialog.getByText('来自 SkillHub，无需安装。')).toBeVisible();
    await expect.element(dialog.getByText('用可验证的证据记录结论。')).toBeVisible();
    await expect.element(dialog.getByRole('img', { name: '仓库图像' })).not.toBeInTheDocument();
    await expect
      .element(dialog.getByRole('button', { name: /安装|install/i }))
      .not.toBeInTheDocument();
    expect(mocks.updateSkillHub).not.toHaveBeenCalled();
  });

  it('保存自定义地址，在同步完成后显示新仓库技能', async () => {
    const url = 'https://example.invalid/team/skills.git';
    const checking = makeHub({ url, status: 'checking' });
    mocks.configureSkillHub.mockResolvedValue({ success: true, data: checking.value });
    await renderSettings();

    const input = page.getByRole('textbox', { name: 'SkillHub Git 地址' });
    const save = page.getByRole('button', { name: '保存', exact: true });
    const check = page.getByRole('button', { name: '检查更新', exact: true });
    await expect.element(input).toHaveValue(DEFAULT_SKILL_HUB_URL);
    await expect.element(save).toBeDisabled();
    await expect.element(page.getByText('仓库同步成功后，技能会显示在这里。')).toBeVisible();

    await act(async () => input.fill(url));
    await expect.element(check).toBeDisabled();
    await act(async () => userEvent.keyboard('{Enter}'));
    expect(mocks.configureSkillHub).toHaveBeenCalledExactlyOnceWith({ url });

    mocks.useSkillHubLiveModel.mockReturnValue(checking);
    await renderSettings();
    await expect.element(page.getByRole('status')).toHaveTextContent('正在检查 SkillHub 更新');
    await expect.element(check).toBeDisabled();

    mocks.useSkillHubLiveModel.mockReturnValue(
      makeHub({ url, status: 'ready', revision: '1234567abc', skills: [hubSkill] })
    );
    await renderSettings();
    await expect.element(page.getByRole('status')).toHaveTextContent('已同步 1 项技能。');
    await expect.element(page.getByRole('button', { name: /^评审记录/ })).toBeVisible();
    await expect.element(input).toHaveValue(url);
    await expect.element(save).toBeDisabled();
  });

  it('手动同步失败时显示缓存技能，清空自定义地址后恢复默认仓库', async () => {
    const url = 'git@example.invalid:team/skills.git';
    mocks.useSkillHubLiveModel.mockReturnValue(
      makeHub({ url, status: 'ready', revision: '1234567abc', skills: [hubSkill] })
    );
    mocks.updateSkillHub.mockResolvedValue({
      success: false,
      error: { message: '仓库暂时不可访问。' },
    });
    mocks.configureSkillHub.mockResolvedValue({ success: true, data: makeHub().value });
    await renderSettings();

    const check = page.getByRole('button', { name: '检查更新', exact: true });
    await act(async () => check.click());
    expect(mocks.updateSkillHub).toHaveBeenCalledTimes(1);
    await expect.element(page.getByRole('status')).toHaveTextContent('仓库暂时不可访问。');
    await expect.element(page.getByRole('status')).toHaveTextContent('仍在使用上次同步的技能。');
    await expect.element(page.getByRole('button', { name: /^评审记录/ })).toBeVisible();
    await expect.element(check).toBeEnabled();

    const input = page.getByRole('textbox', { name: 'SkillHub Git 地址' });
    await act(async () => input.fill(''));
    await act(async () => page.getByRole('button', { name: '保存', exact: true }).click());
    expect(mocks.configureSkillHub).toHaveBeenCalledExactlyOnceWith({ url: '' });
    mocks.useSkillHubLiveModel.mockReturnValue(makeHub());
    await renderSettings();
    await expect.element(input).toHaveValue(DEFAULT_SKILL_HUB_URL);
    await expect.element(page.getByRole('button', { name: /^评审记录/ })).not.toBeInTheDocument();
  });

  it('提示无效地址，不丢弃草稿或检查该地址', async () => {
    const url = 'http://example.invalid/team/skills.git';
    mocks.configureSkillHub.mockResolvedValue({
      success: false,
      error: { message: '只支持 SSH 或 HTTPS。' },
    });
    await renderSettings();

    const input = page.getByRole('textbox', { name: 'SkillHub Git 地址' });
    await act(async () => input.fill(url));
    await act(async () => page.getByRole('button', { name: '保存', exact: true }).click());
    await expect.element(input).toHaveAttribute('aria-invalid', 'true');
    await expect.element(input).toHaveValue(url);
    await expect.element(page.getByRole('status')).toHaveTextContent('只支持 SSH 或 HTTPS。');
    expect(mocks.updateSkillHub).not.toHaveBeenCalled();
  });
});
