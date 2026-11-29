import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { WorkbenchCreate } from '../api/workbench-contract';
import { bindWorkbenchProjects } from './workbench-bindings';

describe('锁定参与仓', () => {
  let root: string;
  const git = (repo: string, ...args: string[]) =>
    execFileSync('git', ['-C', join(root, repo), ...args], { encoding: 'utf8' }).trim();
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'ply-bind-'));
    for (const repo of ['api', 'web', 'plain']) {
      await mkdir(join(root, repo));
      if (repo === 'plain') continue;
      git(repo, 'init', '-q', '-b', 'main');
      await mkdir(join(root, repo, 'module'));
      await writeFile(join(root, repo, 'module', 'file'), repo);
      git(repo, 'add', '.');
      git(
        repo,
        '-c',
        'user.name=Ply',
        '-c',
        'user.email=ply@example.invalid',
        '-c',
        'commit.gpgsign=false',
        'commit',
        '-qm',
        'base'
      );
    }
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });
  const load = async (id: string) => ({
    id,
    type: 'local' as const,
    path: join(root, id),
    repositoryWorkspaceId: id,
  });
  const make = (...ids: string[]): WorkbenchCreate => ({
    id: crypto.randomUUID(),
    title: '取消订单',
    goal: '重复取消没有副作用',
    template: { id: 'default', version: 1 },
    strategy: 'mainline',
    projects: ids.map((projectId) => ({
      projectId,
      sourceBranch: { type: 'local', branch: 'main' },
      integrationBranch: 'req/cancel',
      targetBranch: 'main',
      modules: ['module'],
    })),
  });
  it('从两个 Git 根锁定精确基线，不切换项目分支', async () => {
    const result = await bindWorkbenchProjects(make('api', 'web'), load);
    expect(result.map((x) => x.baselineCommit)).toEqual(
      ['api', 'web'].map((x) => git(x, 'rev-parse', 'HEAD'))
    );
    expect(git('api', 'branch', '--show-current')).toBe('main');
  });
  it('拒绝非仓库、同仓重复绑定、变动的基线与被占用的集成分支', async () => {
    await expect(bindWorkbenchProjects(make('plain'), load)).rejects.toThrow();
    await expect(bindWorkbenchProjects(make('web', 'web'), load)).rejects.toThrow('同一 Git');
    const request = make('api');
    request.projects[0].expectedBaselineCommit = '0'.repeat(40);
    await expect(bindWorkbenchProjects(request, load)).rejects.toThrow('新提交');
    git('api', 'branch', 'req/cancel');
    await expect(bindWorkbenchProjects(make('api'), load)).rejects.toThrow('已存在');
  });
  it('确认前复查 Git 命名空间及远端跟踪分支冲突', async () => {
    const request = make('api');
    git('api', 'branch', 'req/cancel/child');
    await expect(bindWorkbenchProjects(request, load)).rejects.toThrow('已存在');
    git('api', 'branch', '-D', 'req/cancel/child');
    git('api', 'update-ref', 'refs/remotes/origin/req', 'HEAD');
    await expect(bindWorkbenchProjects(request, load)).rejects.toThrow('已存在');
  });
});
