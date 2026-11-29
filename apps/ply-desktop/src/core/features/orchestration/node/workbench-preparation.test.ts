import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkbenchPrepare } from '../api/workbench-contract';
import type { resolveRequirementSource } from './requirement-source';
import { updatePlan } from './storage';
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
  const fixture = () => {
    const analyze = vi
      .fn<Parameters<typeof createWorkbenchPreparation>[0]['analyze']>()
      .mockResolvedValue(JSON.stringify(analyzed));
    const occupiedBranches = vi.fn<(repositoryId: string) => string[]>(() => []);
    const resolveSource = vi.fn<typeof resolveRequirementSource>(async (content) => content);
    const prepare = createWorkbenchPreparation({
      now: () => date,
      loadProject: async (id) => ({
        id,
        type: 'local',
        path: join(root, id),
        repositoryWorkspaceId: id,
      }),
      analyze,
      occupiedBranches,
      resolveSource,
    });
    return { prepare, analyze, occupiedBranches, resolveSource };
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

  it('用一个隔离分析结果按各项目规则生成分支，不创建 Git refs', async () => {
    await updatePlan(join(root, 'api'), (settings) => ({
      ...settings,
      roles: settings.roles.map((role) =>
        role.id === 'analysis' ? { ...role, execution: { provider: 'claude' } } : role
      ),
      templates: settings.templates.map((template) =>
        template.id === 'bug' ? { ...template, branchPrefix: 'hotfix' } : template
      ),
    }));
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
        integrationBranch: '261129-' + (projectId === 'api' ? 'hotfix' : 'fix') + '-repeat-cancel',
      })),
    });
    expect(analyze).toHaveBeenCalledExactlyOnceWith({
      execution: { provider: 'claude' },
      prompt: expect.stringContaining(input.content),
      signal,
    });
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
