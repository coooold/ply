import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  archiveStatus,
  inspectDelivery,
  renderArchiveReport,
  type CandidateCommit,
  type DeliveryInput,
  type DeliveryRepository,
} from './archive';
import { advanceIntegrationBranch, deliveryGit, retentionRef, retainCommit } from './git-retention';
import { verifyMainlineRevert } from './mainline-revert';
import {
  cleanupRollbackWorktree,
  inspectRollbackWorktree,
  type RollbackWorktree,
} from './rollback-worktrees';

type Repo = DeliveryRepository & { baseline: string; signed: string; tree: string };

vi.setConfig({ testTimeout: 30_000 });

let root: string;

async function git(cwd: string, ...args: string[]): Promise<string> {
  return (await deliveryGit(cwd).exec(args)).stdout.trim();
}

async function createRepo(repositoryId: string): Promise<Repo> {
  const repositoryPath = path.join(root, repositoryId);
  const tree = path.join(root, `${repositoryId}-task`);
  await git(root, 'init', '--initial-branch=main', repositoryPath);
  await git(repositoryPath, 'config', 'user.email', 'local@example.invalid');
  await git(repositoryPath, 'config', 'user.name', 'Local test');
  await writeFile(path.join(repositoryPath, 'initial'), 'baseline');
  await git(repositoryPath, 'add', '.');
  await git(repositoryPath, 'commit', '-m', 'Baseline');
  const baseline = await git(repositoryPath, 'rev-parse', 'HEAD');
  await git(repositoryPath, 'worktree', 'add', '--no-track', '-b', 'ply/task', tree, baseline);
  await writeFile(path.join(tree, 'cancel'), repositoryId);
  await git(tree, 'add', '.');
  await git(tree, 'commit', '-m', 'Implement cancellation');
  return {
    repositoryId,
    repositoryPath,
    integrationBranch: 'ply/requirement/cancel',
    targetBranch: 'main',
    baseline,
    signed: await git(tree, 'rev-parse', 'HEAD'),
    tree,
  };
}

async function accept(repo: Repo): Promise<void> {
  await advanceIntegrationBranch({
    requirementId: 'cancel-order',
    repositoryPath: repo.repositoryPath,
    integrationBranch: repo.integrationBranch,
    expectedPrevious: repo.baseline,
    commit: repo.signed,
  });
}

function candidates(repos: Repo[]): CandidateCommit[] {
  return repos.map((repo) => ({ repositoryId: repo.repositoryId, commit: repo.signed }));
}

beforeEach(async () => {
  root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'ply-archive-git-')));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('archive strategies on actual local repositories', () => {
  it('retains exactly the two signed versions in independent mode, not a later branch HEAD', async () => {
    const api = await createRepo('api');
    const web = await createRepo('web');
    const input: DeliveryInput = {
      requirementId: 'cancel-order',
      strategy: 'independent',
      repositories: [api, web],
      candidates: candidates([api, web]),
    };
    expect(archiveStatus(await inspectDelivery(input))).toEqual({ status: 'pending' });
    await accept(api);
    await accept(web);
    await accept(web); // idempotent after restart
    await git(web.tree, 'commit', '--allow-empty', '-m', 'Follow-up');
    await git(
      web.repositoryPath,
      'branch',
      '-f',
      web.integrationBranch,
      await git(web.tree, 'rev-parse', 'HEAD')
    );

    const inspection = await inspectDelivery(input);
    expect(archiveStatus(inspection)).toEqual({ status: 'ready', candidates: input.candidates });
    for (const repo of [api, web]) {
      const ref = retentionRef(input.requirementId, repo.signed);
      expect(await git(repo.repositoryPath, 'rev-parse', ref)).toBe(repo.signed);
    }
    const report = renderArchiveReport({
      requirementId: input.requirementId,
      title: '取消订单',
      archivedAt: Date.UTC(2026, 10, 29),
      strategy: input.strategy,
      inspection,
      history: [{ kind: 'revision', id: 'r2', data: { reason: '重复点击不应再次取消' } }],
    });
    expect(report).toContain(api.signed);
    expect(report).toContain(web.signed);
    expect(report).toContain('重复点击不应再次取消');
    expect(report).toContain('retained');
  });

  it('blocks partial mainline integration and requires validation for the exact actual combination', async () => {
    const api = await createRepo('api');
    const web = await createRepo('web');
    const input: DeliveryInput = {
      requirementId: 'cancel-order',
      strategy: 'merge-main',
      repositories: [api, web],
      candidates: candidates([api, web]),
    };
    await git(api.repositoryPath, 'merge', '--ff-only', api.signed);
    expect(archiveStatus(await inspectDelivery(input))).toEqual({ status: 'partial' });
    await git(web.repositoryPath, 'merge', '--no-ff', '-m', 'Merge cancellation', web.signed);
    const inspection = await inspectDelivery(input);
    const actual = [
      { repositoryId: api.repositoryId, commit: api.signed },
      {
        repositoryId: web.repositoryId,
        commit: await git(web.repositoryPath, 'rev-parse', 'HEAD'),
      },
    ];
    expect(archiveStatus(inspection)).toEqual({
      status: 'retest-required',
      changedRepositories: [web.repositoryId],
      candidates: actual,
    });
    expect(
      archiveStatus(inspection, { reportId: 'old', status: 'pass', candidates: input.candidates })
        .status
    ).toBe('retest-required');
    expect(
      archiveStatus(inspection, { reportId: 'failed', status: 'needs-work', candidates: actual })
        .status
    ).toBe('retest-required');
    expect(
      archiveStatus(inspection, { reportId: 'retest', status: 'pass', candidates: actual })
    ).toEqual({ status: 'ready', candidates: actual, retestReportId: 'retest' });
    await git(web.repositoryPath, 'commit', '--allow-empty', '-m', 'Main changed during review');
    expect(
      archiveStatus(await inspectDelivery(input), {
        reportId: 'retest',
        status: 'pass',
        candidates: actual,
      }).status
    ).toBe('retest-required');
  });

  it('verifies a squashed landing by trees, not an arbitrary mainline commit claimed by the owner', async () => {
    const api = await createRepo('api');
    const input: DeliveryInput = {
      requirementId: 'cancel-order',
      strategy: 'merge-main',
      repositories: [api],
      candidates: candidates([api]),
    };
    await writeFile(path.join(api.repositoryPath, 'unrelated'), 'unrelated');
    await git(api.repositoryPath, 'add', '.');
    await git(api.repositoryPath, 'commit', '-m', 'Main advanced');
    const targetBefore = await git(api.repositoryPath, 'rev-parse', 'HEAD');
    const unrelated = {
      ...api,
      rewrittenLanding: { targetBefore: api.baseline, landedCommit: targetBefore },
    };
    expect(
      archiveStatus(await inspectDelivery({ ...input, repositories: [unrelated] })).status
    ).toBe('pending');

    await git(api.repositoryPath, 'merge', '--squash', api.signed);
    await git(api.repositoryPath, 'commit', '-m', 'Squash cancellation');
    const landedCommit = await git(api.repositoryPath, 'rev-parse', 'HEAD');
    expect(archiveStatus(await inspectDelivery(input)).status).toBe('retest-required');
    const squash = { ...api, rewrittenLanding: { targetBefore, landedCommit } };
    const result = archiveStatus(await inspectDelivery({ ...input, repositories: [squash] }));
    expect(result).toMatchObject({
      status: 'retest-required',
      candidates: [{ repositoryId: api.repositoryId, commit: landedCommit }],
    });
  });

  it('records only a real inverse change already performed on the configured mainline', async () => {
    const api = await createRepo('api');
    await git(api.repositoryPath, 'merge', '--ff-only', api.signed);
    await git(api.repositoryPath, 'commit', '--allow-empty', '-m', 'Unrelated');
    const unrelated = await git(api.repositoryPath, 'rev-parse', 'HEAD');
    const input = {
      requirementId: 'cancel-order',
      repositoryPath: api.repositoryPath,
      targetBranch: 'main',
      signedCommit: api.signed,
      mergedCommit: api.signed,
      revertCommit: unrelated,
    };
    await expect(verifyMainlineRevert(input)).rejects.toThrow('实际内容');
    await git(api.repositoryPath, 'revert', '--no-edit', api.signed);
    const revertCommit = await git(api.repositoryPath, 'rev-parse', 'HEAD');
    const result = await verifyMainlineRevert({ ...input, revertCommit });
    expect(result.actualCommit).toBe(revertCommit);
    expect(await git(api.repositoryPath, 'rev-parse', result.pinRef)).toBe(revertCommit);
    expect(await git(api.repositoryPath, 'rev-parse', 'main')).toBe(revertCommit);
  });

  it('requires one exact Git commit per bound repository', async () => {
    const api = await createRepo('api');
    const input: DeliveryInput = {
      requirementId: 'cancel-order',
      strategy: 'independent',
      repositories: [api],
      candidates: candidates([api]),
    };
    await expect(
      inspectDelivery({ ...input, candidates: [...input.candidates, ...input.candidates] })
    ).rejects.toThrow('缺失或重复');
    await expect(
      inspectDelivery({ ...input, candidates: [{ repositoryId: 'api', commit: 'main' }] })
    ).rejects.toThrow('完整');
    await expect(
      inspectDelivery({ ...input, candidates: [{ repositoryId: 'foreign', commit: api.signed }] })
    ).rejects.toThrow('参与仓库');
  });

  it('never rewinds or updates a checked-out integration branch', async () => {
    const api = await createRepo('api');
    await accept(api);
    await git(api.repositoryPath, 'checkout', api.integrationBranch);
    await git(api.tree, 'commit', '--allow-empty', '-m', 'Next result');
    const commit = await git(api.tree, 'rev-parse', 'HEAD');
    const request = {
      requirementId: 'cancel-order',
      repositoryPath: api.repositoryPath,
      integrationBranch: api.integrationBranch,
      commit,
      expectedPrevious: api.signed,
    };
    await expect(advanceIntegrationBranch(request)).rejects.toThrow('已在工作树中检出');
    await git(api.repositoryPath, 'checkout', 'main');
    await advanceIntegrationBranch(request);
    await expect(
      advanceIntegrationBranch({ ...request, commit: api.signed, expectedPrevious: commit })
    ).rejects.toThrow('不包含');
    expect(await git(api.repositoryPath, 'rev-parse', api.integrationBranch)).toBe(commit);
  });
});

describe('rollback cleanup on Git worktrees', () => {
  function task(repo: Repo): RollbackWorktree {
    return {
      requirementId: 'cancel-order',
      attemptId: 'attempt-1',
      repositoryPath: repo.repositoryPath,
      worktreePath: repo.tree,
      branch: 'ply/task',
      deliveredCommits: [repo.signed],
    };
  }

  it('retains dirty, ignored, and foreign trees, as well as trees with unknown active processes', async () => {
    const api = await createRepo('api');
    const web = await createRepo('web');
    expect(await cleanupRollbackWorktree(task(api), false)).toMatchObject({
      status: 'retained',
      reason: 'active-or-unknown',
    });
    expect(
      await inspectRollbackWorktree({ ...task(api), worktreePath: web.tree }, true)
    ).toMatchObject({ status: 'retained', reason: 'unsafe' });

    await writeFile(path.join(api.tree, 'cancel'), 'dirty');
    expect(await cleanupRollbackWorktree(task(api), true)).toMatchObject({
      status: 'retained',
      reason: 'dirty',
    });
    await git(api.tree, 'restore', 'cancel');
    await writeFile(path.join(api.tree, 'not-tracked'), 'work in progress');
    expect(await cleanupRollbackWorktree(task(api), true)).toMatchObject({
      status: 'retained',
      reason: 'dirty',
    });
    await rm(path.join(api.tree, 'not-tracked'));
    await git(api.tree, 'config', 'core.excludesFile', path.join(root, 'local-ignore'));
    await writeFile(path.join(root, 'local-ignore'), 'secret.dev\n');
    await writeFile(path.join(api.tree, 'secret.dev'), 'keep ignored files too');
    expect(await cleanupRollbackWorktree(task(api), true)).toMatchObject({
      status: 'retained',
      reason: 'dirty',
    });
  });

  it('removes only a stopped clean tree and pins the signed commit even after task branch deletion', async () => {
    const api = await createRepo('api');
    expect(await inspectRollbackWorktree(task(api), true)).toMatchObject({
      status: 'can-clean',
      head: api.signed,
    });
    expect(await cleanupRollbackWorktree(task(api), true)).toMatchObject({ status: 'cleaned' });
    expect(await cleanupRollbackWorktree(task(api), true)).toMatchObject({ status: 'absent' });
    await git(api.repositoryPath, 'branch', '-D', 'ply/task');
    const pinned = retentionRef('cancel-order', api.signed);
    expect(await git(api.repositoryPath, 'rev-parse', pinned)).toBe(api.signed);
    expect(
      await retainCommit({
        requirementId: 'cancel-order',
        repositoryPath: api.repositoryPath,
        commit: api.signed,
      })
    ).toBe(pinned);
  });
});
