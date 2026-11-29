import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { schemaRef, type Json } from '../../api/plugins/protocol';
import type { HostRequest } from '../engine/engine';
import { createWorkbenchDraftRunner } from './authoring';
import { workspaceGit } from './git';

const paths: string[] = [];
afterEach(async () => {
  await Promise.all(paths.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

async function seedRepository(repositoryId: string) {
  const path = await mkdtemp(join(tmpdir(), 'ply-authoring-test-'));
  paths.push(path);
  const git = workspaceGit(path);
  await git(['init', '--initial-branch=main']);
  await git(['config', 'user.email', 'fixture@example.invalid']);
  await git(['config', 'user.name', 'Fixture']);
  await writeFile(join(path, 'orders.txt'), 'baseline\n');
  await git(['add', 'orders.txt']);
  await git(['commit', '-m', 'fixture base']);
  const baselineCommit = await git(['rev-parse', 'HEAD']);
  return { path, git, repositoryId, projectId: 'project-' + repositoryId, baselineCommit };
}

const bundleRef = { ...schemaRef('candidate.set'), id: 'bundle', revision: 'A3+W1' };
const planRef = { ...schemaRef('development.plan'), id: 'plan', revision: 'v1' };
const briefRef = { ...schemaRef('requirement.brief'), id: 'brief', revision: 'v1' };
const requestOf = (options: {
  kind: 'candidate.review.form' | 'requirement.doc';
  inputs: HostRequest['context']['inputs'];
  read: HostRequest['read'];
  repositoryIds: string[];
}): HostRequest => ({
  key: 'draft',
  service: 'authoring.draft',
  context: {
    requirementId: 'requirement',
    attemptId: 'attempt',
    nodeId: 'node',
    repositoryIds: options.repositoryIds,
    config: {},
    inputs: options.inputs,
    signal: new AbortController().signal,
  },
  request: { kind: options.kind, inputs: options.inputs },
  read: options.read,
});

describe('只读需求草案宿主', () => {
  it('只读取固定双仓候选，不读更新后的 HEAD 和脏工作区', async () => {
    const api = await seedRepository('api');
    const web = await seedRepository('web');
    await writeFile(join(api.path, 'orders.txt'), 'cancelled version A3\n');
    await writeFile(join(api.path, 'unreviewable.bin'), Buffer.from([0, 1, 9]));
    await api.git(['add', '--all']);
    await api.git(['commit', '-m', 'candidate A3']);

    await writeFile(join(web.path, 'orders.txt'), 'button version W1\n');
    await web.git(['commit', '-am', 'candidate W1']);

    const candidates = await Promise.all(
      [api, web].map(async (repo) => ({
        repositoryId: repo.repositoryId,
        commit: await repo.git(['rev-parse', 'HEAD']),
      }))
    );
    await writeFile(join(api.path, 'orders.txt'), 'LATER_HEAD_NOT_REVIEWED\n');
    await api.git(['commit', '-am', 'unapproved later main']);
    await writeFile(join(web.path, 'orders.txt'), 'DIRTY_WORKTREE_NOT_REVIEWED\n');

    const runReadOnly = vi.fn(async (prompt: string) => {
      expect(prompt).toContain('cancelled version A3');
      expect(prompt).toContain('button version W1');
      expect(prompt).toContain(candidates[0].commit);
      expect(prompt).toContain(candidates[1].commit);
      expect(prompt).not.toContain('LATER_HEAD_NOT_REVIEWED');
      expect(prompt).not.toContain('DIRTY_WORKTREE_NOT_REVIEWED');
      expect(prompt).not.toContain(api.path);
      expect(prompt).not.toContain(web.path);
      return JSON.stringify({
        summary: '候选报告',
        findings: [{ severity: 'note', message: '扩展取消测试', taskIds: ['audit', 'invented'] }],
      });
    });
    const read = vi.fn<HostRequest['read']>(async (ref): Promise<Json> => {
      if (ref.id === bundleRef.id) return { candidates };
      return {
        milestones: [
          {
            id: 'cancel',
            title: '取消',
            goal: '取消',
            acceptance: ['可重复取消'],
            tasks: [{ id: 'audit', repositoryId: 'api', goal: '审计', modulePaths: ['.'] }],
          },
        ],
      };
    });
    const run = createWorkbenchDraftRunner({
      runReadOnly,
      resolveRepository: (_, id) => [api, web].find((repo) => repo.repositoryId === id) ?? null,
    });
    const request = requestOf({
      kind: 'candidate.review.form',
      inputs: { bundle: [bundleRef], plan: [planRef] },
      repositoryIds: ['api', 'web'],
      read,
    });

    await expect(run(request, new AbortController().signal)).resolves.toMatchObject({
      kind: 'draft',
      value: {
        summary: '候选报告',
        findings: [
          { severity: 'blocker', message: expect.stringContaining('二进制') },
          { severity: 'note', taskIds: ['audit'] },
        ],
      },
    });
    expect(read).toHaveBeenCalledTimes(2);
    expect(runReadOnly).toHaveBeenCalledOnce();
  });

  it('参数替换或候选越界时不派发，不按标题或当前分支猜候选', async () => {
    const runReadOnly = vi.fn();
    const repository = {
      repositoryId: 'api',
      projectId: 'project',
      baselineCommit: '1'.repeat(40),
      path: '/not-used',
    };
    const run = createWorkbenchDraftRunner({
      runReadOnly,
      resolveRepository: () => repository,
    });
    const read = vi.fn<HostRequest['read']>(async () => ({
      candidates: [{ repositoryId: 'outside', commit: '2'.repeat(40) }],
    }));
    const request = requestOf({
      kind: 'candidate.review.form',
      inputs: { bundle: [bundleRef] },
      repositoryIds: ['api'],
      read,
    });
    const signal = new AbortController().signal;
    await expect(
      run({ ...request, request: { kind: 'candidate.review.form', inputs: {} } }, signal)
    ).rejects.toMatchObject({ code: 'SCOPE_DENIED' });
    expect(read).not.toHaveBeenCalled();
    await expect(run(request, signal)).rejects.toMatchObject({ code: 'SCOPE_DENIED' });
    expect(runReadOnly).not.toHaveBeenCalled();
  });

  it('验证草案数据结构，并拒绝晚到的已取消结果', async () => {
    const controller = new AbortController();
    const baselineCommit = '1'.repeat(40);
    const runReadOnly = vi.fn<(prompt: string, signal: AbortSignal) => Promise<string>>();
    const output: Json = {
      title: '取消订单',
      goals: ['可以撤销'],
      successCriteria: ['可重复操作'],
      outOfScope: [],
      questions: [],
    };
    const run = createWorkbenchDraftRunner({
      runReadOnly,
      resolveRepository: () => ({
        repositoryId: 'api',
        projectId: 'project',
        baselineCommit,
        path: '/not-used',
      }),
    });
    const request = requestOf({
      kind: 'requirement.doc',
      inputs: { brief: [briefRef] },
      repositoryIds: ['api'],
      read: async () => ({
        title: '取消订单',
        goal: '取消未支付订单',
        repositories: [{ repositoryId: 'api', baselineCommit }],
      }),
    });

    runReadOnly.mockResolvedValueOnce('{"wrong":true}');
    await expect(run(request, controller.signal)).rejects.toThrow('结构要求');
    runReadOnly.mockResolvedValueOnce(JSON.stringify(output));
    await expect(run(request, controller.signal)).resolves.toEqual({
      kind: 'draft',
      value: output,
    });
    runReadOnly.mockImplementationOnce(async () => {
      controller.abort(new Error('cancelled'));
      return JSON.stringify(output);
    });
    await expect(run(request, controller.signal)).rejects.toThrow('cancelled');
  });
});
