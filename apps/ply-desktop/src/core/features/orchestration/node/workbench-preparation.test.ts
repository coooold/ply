import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkbenchPrepare } from '../api/workbench-contract';
import { isV2RequirementWorkbenchTemplate } from '../api/workbench-contract';
import type { resolvePublicRequirementLink, resolveRequirementSource } from './requirement-source';
import { createWorkbenchPreparation } from './workbench-preparation';

const analyzed = {
  title: '修复重复取消',
  goal: '重复取消订单不产生副作用。',
  category: 'bug',
  branchSlug: 'repeat-cancel',
};
const date = new Date(2026, 10, 29, 12);

describe('预览新需求', () => {
  let root: string;
  const git = (repo: string, ...args: string[]) =>
    execFileSync('git', ['-C', join(root, repo), ...args], { encoding: 'utf8' }).trim();
  const request = (...ids: string[]): WorkbenchPrepare => ({
    content: '重复取消订单时后台任务被执行两次。',
    projects: ids.map((projectId) => ({
      projectId,
      sourceBranch: { type: 'local', branch: 'main' },
      expectedBaselineCommit: git(projectId, 'rev-parse', 'HEAD'),
    })),
  });
  const fixture = (withAnalyze = true) => {
    const analyze = vi
      .fn<NonNullable<Parameters<typeof createWorkbenchPreparation>[0]['analyze']>>()
      .mockResolvedValue(JSON.stringify(analyzed));
    const occupiedBranches = vi.fn<(repositoryId: string) => string[]>(() => []);
    const resolveSource = vi.fn<typeof resolveRequirementSource>(async (content) => content);
    const resolvePublicLink = vi.fn<typeof resolvePublicRequirementLink>().mockResolvedValue(null);
    const prepare = createWorkbenchPreparation({
      now: () => date,
      loadProject: async (id) => ({
        id,
        type: 'local',
        path: join(root, id),
        repositoryWorkspaceId: id,
      }),
      analyze: withAnalyze ? analyze : undefined,
      occupiedBranches,
      resolveSource,
      resolvePublicLink,
    });
    return { prepare, analyze, occupiedBranches, resolveSource, resolvePublicLink };
  };

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'ply-workbench-preview-'));
    for (const repo of ['api', 'web']) {
      await mkdir(join(root, repo));
      git(repo, 'init', '-q', '-b', 'main');
      git(
        repo,
        '-c',
        'user.name=Ply',
        '-c',
        'user.email=ply@example.invalid',
        '-c',
        'commit.gpgsign=false',
        'commit',
        '--allow-empty',
        '-qm',
        'base'
      );
    }
  });
  afterEach(async () => rm(root, { recursive: true, force: true }));

  it('忽略并保留旧项目编排配置，使用统一规则生成分支且不创建 Git refs', async () => {
    const oldSettings = join(root, 'api', '.ply', 'orchestration.json');
    await mkdir(join(root, 'api', '.ply'));
    await writeFile(oldSettings, '{broken');
    const { prepare, analyze } = fixture();
    const input = request('api', 'web');
    const signal = new AbortController().signal;
    const result = await prepare(input, signal);
    expect(result).toEqual({
      title: analyzed.title,
      goal: analyzed.goal,
      content: input.content,
      projects: input.projects.map(({ projectId, expectedBaselineCommit }) => ({
        projectId,
        expectedBaselineCommit,
        integrationBranch: '261129-fix-repeat-cancel',
      })),
    });
    expect(analyze).toHaveBeenCalledExactlyOnceWith({
      execution: { provider: 'codex' },
      prompt: expect.stringContaining(input.content),
      signal,
    });
    expect(await readFile(oldSettings, 'utf8')).toBe('{broken');
    for (const repo of ['api', 'web']) expect(git(repo, 'branch', '--list')).toBe('* main');
  });

  it('保留链接解析出的正文并避开仓库及其他需求已占用的分支', async () => {
    const { prepare, resolveSource, analyze, occupiedBranches } = fixture();
    const content = '网页来源：https://example.invalid/requirements\n\n需求正文';
    resolveSource.mockResolvedValue(content);
    git('api', 'update-ref', 'refs/remotes/origin/261129-fix-repeat-cancel/child', 'HEAD');
    occupiedBranches.mockImplementation((repositoryId) =>
      repositoryId === 'web' ? ['261129-FIX-REPEAT-CANCEL'] : []
    );
    const input = {
      ...request('api', 'web'),
      content: 'https://example.invalid/requirements?token=private',
    };
    const result = await prepare(input, new AbortController().signal);
    expect(result.content).toBe(content);
    expect(analyze.mock.calls[0][0].prompt).toContain('需求正文');
    expect(analyze.mock.calls[0][0].prompt).not.toContain('token=private');
    expect(result.projects.map(({ integrationBranch }) => integrationBranch)).toEqual([
      expect.stringMatching(/^261129-fix-repeat-cancel-\d{4}$/),
      expect.stringMatching(/^261129-fix-repeat-cancel-\d{4}$/),
    ]);
  });

  it('简化流程直接使用开发目标，不解析链接或启动需求分析，仍校验 Git 基线和分支冲突', async () => {
    const { prepare, analyze, occupiedBranches, resolveSource } = fixture();
    const content = '修复按钮失焦\n参考：https://example.invalid/design';
    const input = { ...request('api', 'web'), content, mode: 'simple' as const };
    const result = await prepare(input);
    expect(result).toMatchObject({ title: '修复按钮失焦', goal: content, content });
    const branch = result.projects[0].integrationBranch;
    expect(branch).toMatch(/^261129-task-[0-9a-f]{12}$/);
    expect(result.projects).toEqual(
      input.projects.map(({ projectId, expectedBaselineCommit }) => ({
        projectId,
        expectedBaselineCommit,
        integrationBranch: branch,
      }))
    );

    git('api', 'update-ref', 'refs/remotes/origin/' + branch + '/child', 'HEAD');
    occupiedBranches.mockImplementation((repositoryId) => (repositoryId === 'web' ? [branch] : []));
    const second = await prepare(input);
    expect(second.projects.map(({ integrationBranch }) => integrationBranch)).toEqual([
      expect.stringMatching(new RegExp('^' + branch + '-\\d{4}$')),
      expect.stringMatching(new RegExp('^' + branch + '-\\d{4}$')),
    ]);
    await expect(
      prepare({
        ...input,
        projects: [{ ...input.projects[0], expectedBaselineCommit: '0'.repeat(40) }],
      })
    ).rejects.toThrow('新提交');
    expect(analyze).not.toHaveBeenCalled();
    expect(resolveSource).not.toHaveBeenCalled();
    for (const repo of ['api', 'web']) expect(git(repo, 'branch', '--list')).toBe('* main');
  });

  it('没有需求分析服务时仍可准备简化流程', async () => {
    const { prepare } = fixture(false);
    const input = request('api');
    await expect(prepare(input)).rejects.toThrow('需求分析 Agent 暂不可用');
    await expect(prepare({ ...input, mode: 'simple' })).resolves.toMatchObject({
      goal: input.content,
    });
  });

  it('v2 私有链接保留原文，未读时不请求 Agent 或伪造目标', async () => {
    const { prepare, analyze, resolveSource, resolvePublicLink } = fixture();
    const content = '  https://username:password@internal.example/private?sig=signed-token#key\n';
    const input = { ...request('api'), content, mode: 'requirement-v2' as const };
    const result = await prepare(input);
    expect(result).toMatchObject({
      title: '链接需求',
      goal: '链接正文未能读取。可粘贴需求正文完善预览，或确认创建后由需求分析读取。',
      content,
    });
    const branch = result.projects[0].integrationBranch;
    expect(branch).toMatch(/-source-link$/);
    expect(JSON.stringify({ title: result.title, goal: result.goal, branch })).not.toMatch(
      /username|password|internal\.example|signed-token/
    );
    const refreshed = await prepare({
      ...input,
      content: content.replace('signed-token', 'new-signature'),
    });
    expect(refreshed.projects[0].integrationBranch).toBe(branch);
    const labelled = await prepare({ ...input, content: '需求文档：' + content.trim() });
    expect(labelled).toMatchObject({ title: result.title, goal: result.goal });

    const abort = new AbortController();
    abort.abort(new Error('用户取消'));
    await expect(prepare(input, abort.signal)).rejects.toThrow('用户取消');
    expect(resolveSource).not.toHaveBeenCalled();
    expect(resolvePublicLink).not.toHaveBeenCalled();
    expect(analyze).not.toHaveBeenCalled();
    expect(git('api', 'branch', '--list')).toBe('* main');
  });

  it('v2 描述与私有链接一同提交时，只用描述调用 Agent，保存原文', async () => {
    const { prepare, analyze, resolveSource, resolvePublicLink } = fixture();
    const content = 'https://username:password@internal.example/private?sig=signed-token#key';
    const text = '  重复取消订单\n\n    后台任务不应再执行\n参考： ' + content + '\n';
    const input = { ...request('api'), content: text, mode: 'requirement-v2' as const };
    expect(await prepare({ ...input, content: text })).toMatchObject({
      title: analyzed.title,
      goal: analyzed.goal,
      content: text,
      projects: [
        {
          projectId: 'api',
          expectedBaselineCommit: input.projects[0].expectedBaselineCommit,
          integrationBranch: '261129-fix-repeat-cancel',
        },
      ],
    });
    expect(analyze).toHaveBeenCalledTimes(1);
    expect(analyze.mock.calls[0][0].prompt).toContain('后台任务不应再执行');
    expect(analyze.mock.calls[0][0].prompt).not.toMatch(
      /username|password|internal\.example|signed-token/
    );
    expect(resolveSource).not.toHaveBeenCalled();
    expect(resolvePublicLink).not.toHaveBeenCalled();
  });

  it('v2 匿名链接仅分析读取到的正文；仅链接不可读时提供明确兜底', async () => {
    const { prepare, analyze, resolvePublicLink } = fixture();
    const link = 'https://public.example.invalid/requirements';
    const input = {
      ...request('api'),
      content: '  ' + link + '\n',
      mode: 'requirement-v2' as const,
    };
    const { signal } = new AbortController();
    resolvePublicLink.mockResolvedValue(
      '重复取消订单时不再执行任务。\n引用： https://internal.invalid/private?token=example'
    );
    expect(await prepare(input, signal)).toMatchObject({
      title: analyzed.title,
      goal: analyzed.goal,
      content: input.content,
    });
    expect(resolvePublicLink).toHaveBeenCalledExactlyOnceWith(link, signal);
    expect(analyze.mock.calls[0][0].prompt).toContain('重复取消订单时不再执行任务');
    expect(analyze.mock.calls[0][0].prompt).not.toMatch(
      /public\.example|internal\.invalid|token=example/
    );
    analyze.mockResolvedValueOnce('{"unreadable":true}');
    expect(await prepare(input, signal)).toMatchObject({
      title: '链接需求',
      goal: expect.stringContaining('未能读取'),
    });
    analyze.mockRejectedValueOnce(new Error('Agent 未登录'));
    await expect(prepare(input, signal)).rejects.toThrow('Agent 未登录');
    resolvePublicLink.mockResolvedValueOnce(null);
    expect(await prepare(input, signal)).toMatchObject({
      title: '链接需求',
      content: input.content,
    });
    expect(analyze).toHaveBeenCalledTimes(3);
  });

  it('v2 普通需求使用 Agent，服务不可用或取消时不假装生成成功', async () => {
    const input = { ...request('api'), mode: 'requirement-v2' as const };
    const { prepare, analyze, resolvePublicLink } = fixture();
    expect(await prepare(input)).toMatchObject({ title: analyzed.title, goal: analyzed.goal });
    expect(resolvePublicLink).not.toHaveBeenCalled();
    await expect(fixture(false).prepare(input)).rejects.toThrow('需求分析 Agent 暂不可用');
    const abort = new AbortController();
    analyze.mockImplementationOnce(async () => {
      abort.abort(new Error('用户取消'));
      return '{"unreadable":true}';
    });
    await expect(prepare(input, abort.signal)).rejects.toThrow('用户取消');
  });

  it('只按已发布模板中绑定的需求节点版本识别 v2', () => {
    const type = 'ply.requirements';
    expect(
      isV2RequirementWorkbenchTemplate({
        id: 'custom',
        version: 32,
        nodes: [{ type, version: '2.0.0' }],
      })
    ).toBe(true);
    expect(
      isV2RequirementWorkbenchTemplate({
        id: 'ply.delivery',
        version: 2,
        nodes: [{ type, version: '1.0.0' }],
      })
    ).toBe(false);
    expect(
      isV2RequirementWorkbenchTemplate({ workflow: 'simple', nodes: [{ type, version: '2.0.0' }] })
    ).toBe(false);
  });

  it('校验基线与链接，失败时不启动分析', async () => {
    const { prepare, analyze, resolveSource } = fixture();
    const stale = request('api');
    stale.projects[0].expectedBaselineCommit = '0'.repeat(40);
    await expect(prepare(stale, new AbortController().signal)).rejects.toThrow('新提交');
    await expect(prepare(request('api', 'api'), new AbortController().signal)).rejects.toThrow(
      '同一 Git'
    );
    expect(resolveSource).not.toHaveBeenCalled();
    resolveSource.mockRejectedValueOnce(new Error('链接不可访问'));
    await expect(prepare(request('api'), new AbortController().signal)).rejects.toThrow(
      '链接不可访问'
    );
    expect(analyze).not.toHaveBeenCalled();
  });

  it('拒绝不合规输出、不可读内容和已取消的分析结果', async () => {
    const { prepare, analyze, occupiedBranches } = fixture();
    const input = request('api');
    const { signal } = new AbortController();
    analyze.mockResolvedValueOnce(JSON.stringify({ ...analyzed, branchSlug: 'unsafe/branch' }));
    await expect(prepare(input, signal)).rejects.toThrow('Agent 未返回有效');
    analyze.mockResolvedValueOnce(JSON.stringify({ unreadable: true }));
    await expect(prepare(input, signal)).rejects.toThrow('未能从链接提取需求正文');
    const abort = new AbortController();
    analyze.mockImplementationOnce(async () => {
      abort.abort(new Error('用户取消'));
      return JSON.stringify(analyzed);
    });
    await expect(prepare(input, abort.signal)).rejects.toThrow('用户取消');
    expect(occupiedBranches).not.toHaveBeenCalled();
  });
});
