import { DEFAULT_SKILL_HUB_URL } from '@ply/builtin-skills';
import { LOCAL_HOST_REF } from '@ply/core/primitives/host/api';
import type { CatalogIndex, CatalogSkill } from '@ply/core/primitives/skills/api';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import type { SkillHubSkill, SkillHubState } from '@core/features/skills/api/skill-hub';
import { skillDetailModal } from '@core/features/skills/browser/components/SkillDetailModal';
import { SkillsList } from '@core/features/skills/browser/components/SkillsList';
import type { UseSkillsResult } from '@core/features/skills/browser/components/useSkills';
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
  useSkills: vi.fn<(options: { searchQuery: string }) => UseSkillsResult>(),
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
vi.mock('@core/features/skills/browser/components/useSkills', () => ({
  useSkills: mocks.useSkills,
}));

const skill: CatalogSkill = {
  id: 'test-skill',
  displayName: 'Test Skill',
  description: 'A skill used to exercise the details modal.',
  source: 'local',
  frontmatter: {
    name: 'test-skill',
    description: 'A skill used to exercise the details modal.',
  },
  installed: true,
  localPath: '/tmp/test-skill',
};

const catalog: CatalogIndex = {
  version: 1,
  lastUpdated: new Date(0).toISOString(),
  skills: [skill],
};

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

function makeSkills(options: Partial<UseSkillsResult> = {}): UseSkillsResult {
  return {
    catalog,
    isLoading: false,
    isRefreshing: false,
    searchQuery: '',
    filteredSkills: [skill],
    installedSkills: [skill],
    recommendedSkills: [],
    skillShSearchSkills: [],
    isSearchingSkillSh: false,
    refresh: vi.fn(),
    install: vi.fn(async () => true),
    uninstall: vi.fn(async () => true),
    ...options,
  };
}

beforeAll(() => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
});

describe('SkillsList details modal', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.resetAllMocks();
    mocks.useSkillHubLiveModel.mockReturnValue(makeHub());
    mocks.useSkills.mockImplementation(({ searchQuery }) => makeSkills({ searchQuery }));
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

  it('opens skill details through the catalog modal stack', async () => {
    await act(async () => {
      root.render(
        <ThemeProvider theme="emlight" onThemeChange={vi.fn()}>
          <SkillsList skills={makeSkills()} hubSkills={[]} />
        </ThemeProvider>
      );
    });

    const card = host.querySelector<HTMLElement>('[role="button"]');
    expect(card).not.toBeNull();

    await act(async () => card!.click());

    expect(modalStore.activeModalId).toBe('skillDetailModal');
    expect(modalStore.activeModalArgs?.skill).toEqual(skill);
  });

  it('shows SkillHub skills without a catalog and opens read-only instructions with the keyboard', async () => {
    const skills = makeSkills({
      catalog: null,
      isLoading: true,
      filteredSkills: [],
      installedSkills: [],
    });
    const render = (nextSkills: UseSkillsResult) =>
      act(async () => {
        root.render(
          <ThemeProvider theme="emlight" onThemeChange={vi.fn()}>
            <SkillsList skills={nextSkills} hubSkills={[hubSkill, otherHubSkill]} />
            <ModalRenderer />
          </ThemeProvider>
        );
      });

    await render(skills);
    await expect.element(page.getByText('SkillHub 技能', { exact: true })).toBeVisible();
    for (const title of ['评审记录', '交接说明']) {
      await expect.element(page.getByText(title, { exact: true })).toBeVisible();
    }

    await render({ ...skills, isLoading: false, searchQuery: '  REVIEW-NOTES  ' });
    await expect.element(page.getByText('交接说明', { exact: true })).not.toBeInTheDocument();
    const preview = page.getByRole('button', { name: /^评审记录/ });
    await expect.element(preview).toBeVisible();
    await act(async () => {
      (preview.element() as HTMLElement).focus();
      await userEvent.keyboard('{Enter}');
    });

    const dialog = page.getByRole('dialog', { name: '评审记录', exact: true });
    await expect.element(dialog.getByText('来自 SkillHub，无需安装。')).toBeVisible();
    await expect.element(dialog.getByText('用可验证的证据记录结论。')).toBeVisible();
    await expect.element(dialog.getByRole('img', { name: '仓库图像' })).not.toBeInTheDocument();
    await expect.element(dialog.getByRole('button', { name: /install/i })).not.toBeInTheDocument();
    expect(skills.install).not.toHaveBeenCalled();
    expect(skills.uninstall).not.toHaveBeenCalled();
  });

  async function renderSettings() {
    await act(async () => {
      root.render(
        <ThemeProvider theme="emlight" onThemeChange={vi.fn()}>
          <SkillsPanel host={LOCAL_HOST_REF} />
        </ThemeProvider>
      );
    });
  }

  it('saves a custom address from the existing settings panel and shows new SkillHub skills', async () => {
    const url = 'https://example.invalid/team/skills.git';
    const checking = makeHub({ url, status: 'checking' });
    mocks.configureSkillHub.mockResolvedValue({ success: true, data: checking.value });
    await renderSettings();

    const input = page.getByRole('textbox', { name: 'SkillHub Git 地址' });
    const save = page.getByRole('button', { name: '保存', exact: true });
    const check = page.getByRole('button', { name: '检查更新', exact: true });
    await expect.element(input).toHaveValue(DEFAULT_SKILL_HUB_URL);
    await expect.element(save).toBeDisabled();

    await act(async () => input.fill(url));
    await expect.element(check).toBeDisabled();
    await act(async () => userEvent.keyboard('{Enter}'));
    expect(mocks.configureSkillHub).toHaveBeenCalledExactlyOnceWith({ url });

    mocks.useSkillHubLiveModel.mockReturnValue(checking);
    await renderSettings();
    await expect.element(page.getByRole('status')).toHaveTextContent('正在检查 SkillHub 更新');
    await expect.element(check).toBeDisabled();

    const ready = makeHub({ url, status: 'ready', revision: '1234567abc', skills: [hubSkill] });
    mocks.useSkillHubLiveModel.mockReturnValue(ready);
    await renderSettings();
    await expect.element(page.getByRole('status')).toHaveTextContent('已同步 1 项技能。');
    await expect.element(page.getByRole('button', { name: /^评审记录/ })).toBeVisible();
    await expect.element(page.getByRole('button', { name: /Test Skill/ })).toBeVisible();
    await expect.element(input).toHaveValue(url);
    await expect.element(save).toBeDisabled();
  });

  it('checks for updates manually, keeps cached skills on failure and accepts clearing a custom URL', async () => {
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
  });

  it('shows a rejected address without discarding the draft or checking that URL', async () => {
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
