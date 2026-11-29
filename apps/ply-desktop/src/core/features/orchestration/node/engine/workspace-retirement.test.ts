import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanupRollbackWorktree } from '../delivery/rollback-worktrees';
import { workspaceGit } from '../host/git';
import type { AttemptWorkspace } from '../host/jobs';
import {
  createPrivateIntegrationWorkspaces,
  noLocalProcessInWorktree,
} from './workspace-retirement';

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((path) => rm(path, { recursive: true, force: true }))
  );
});

async function fixture(processCheck?: (path: string) => Promise<boolean>) {
  const repository = await realpath(await mkdtemp(join(tmpdir(), 'ply-retirement-repo-')));
  const appDirectory = await realpath(await mkdtemp(join(tmpdir(), 'ply-retirement-data-')));
  directories.push(repository, appDirectory);
  const git = workspaceGit(repository);
  await git(['init', '-b', 'main']);
  await git(['config', 'user.name', 'Ply Test']);
  await git(['config', 'user.email', 'ply@example.test']);
  await git(['commit', '--allow-empty', '-m', 'baseline']);
  const baselineCommit = await git(['rev-parse', 'HEAD']);
  const branch = 'ply/workbench/' + 'a'.repeat(64);
  const id = 'b8aa5517-1495-498f-b664-f2b88d65d7e0';
  const worktrees = createPrivateIntegrationWorkspaces(
    join(appDirectory, 'integration'),
    processCheck
  );
  const args = {
    repository: { repositoryId: 'repo', projectId: 'project', path: repository, baselineCommit },
    id,
    branch,
    baselineCommit,
    title: '整合',
    signal: new AbortController().signal,
  };
  const allocation = await worktrees.allocate(args);
  const workspace: AttemptWorkspace = {
    ...allocation,
    taskId: id,
    branch,
    baselineCommit,
    repositoryPath: repository,
    repositoryId: 'repo',
    projectId: 'project',
    provenance: 'engine-private',
    requirementId: 'requirement',
    nodeId: 'integration',
    attemptId: 'attempt',
  };
  const cleanup = () =>
    cleanupRollbackWorktree(
      {
        repositoryPath: repository,
        requirementId: 'requirement',
        attemptId: 'attempt',
        branch,
        worktreePath: allocation.path,
        deliveredCommits: [baselineCommit],
      },
      true
    );
  return { workspace, worktrees, args, cleanup, git };
}

describe('private integration worktree retirement lease', () => {
  it('rejects open, dirty, exposed, and unconfirmed trees and preserves the Git commit', async () => {
    const noProcess = vi.fn(async () => false);
    const { workspace, worktrees, cleanup, args, git } = await fixture(noProcess);
    const confirm = vi.fn(async () => true);
    const retire = vi.fn(cleanup);
    expect(
      await worktrees.withStoppedWorkspace(
        { ...workspace, provenance: 'task-service' },
        retire,
        confirm
      )
    ).toBeNull();
    expect(
      await worktrees.withStoppedWorkspace(
        { ...workspace, path: workspace.repositoryPath },
        retire,
        confirm
      )
    ).toBeNull();
    expect(confirm).not.toHaveBeenCalled();
    expect(await worktrees.withStoppedWorkspace(workspace, retire, async () => false)).toBeNull();
    expect(await worktrees.withStoppedWorkspace(workspace, retire, confirm)).toBeNull();
    expect(retire).not.toHaveBeenCalled();
    noProcess.mockResolvedValue(true);
    const dirty = join(workspace.path, 'untracked.txt');
    await writeFile(dirty, 'keep me');
    expect(await worktrees.withStoppedWorkspace(workspace, retire, confirm)).toMatchObject({
      status: 'retained',
      reason: 'dirty',
    });
    expect((await stat(dirty)).size).toBe(7);
    await rm(dirty);
    expect(await worktrees.withStoppedWorkspace(workspace, retire, confirm)).toMatchObject({
      status: 'cleaned',
    });
    await expect(stat(workspace.path)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(git(['rev-parse', workspace.branch])).resolves.toBe(workspace.baselineCommit);
    await expect(worktrees.allocate(args)).rejects.toMatchObject({ code: 'STALE_ATTEMPT' });
  });

  it.skipIf(process.platform !== 'darwin')('refuses a worktree with a live local cwd', async () => {
    const { workspace, worktrees, cleanup } = await fixture();
    expect(await noLocalProcessInWorktree(workspace.path)).toBe(true);
    const shell = spawn('/bin/sleep', ['30'], { cwd: workspace.path, stdio: 'ignore' });
    try {
      await once(shell, 'spawn');
      const remove = vi.fn(cleanup);
      expect(await worktrees.withStoppedWorkspace(workspace, remove, async () => true)).toBeNull();
      expect(remove).not.toHaveBeenCalled();
    } finally {
      const exited = once(shell, 'exit');
      shell.kill();
      await exited;
    }
  });
});
