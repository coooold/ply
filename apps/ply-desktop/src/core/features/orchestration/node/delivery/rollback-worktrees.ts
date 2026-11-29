import { lstat, realpath } from 'node:fs/promises';
import path from 'node:path';
import {
  canonicalRepositoryRoot,
  deliveryGit,
  fullCommit,
  localBranchRef,
  registeredWorktrees,
  retainCommit,
} from './git-retention';

/** This metadata comes only from the durable task/job record, never from the renderer. */
export type RollbackWorktree = {
  requirementId: string;
  attemptId: string;
  repositoryPath: string;
  worktreePath: string;
  branch: string;
  deliveredCommits: readonly string[];
};

type RetainReason = 'active-or-unknown' | 'unsafe' | 'dirty' | 'locked' | 'git-error';

export type WorktreeCleanup =
  | { worktree: RollbackWorktree; status: 'can-clean'; head: string; canonicalPath: string }
  | { worktree: RollbackWorktree; status: 'cleaned' | 'absent' }
  | { worktree: RollbackWorktree; status: 'retained'; reason: RetainReason; message: string };

export async function inspectRollbackWorktree(
  worktree: RollbackWorktree,
  confirmedStopped: boolean
): Promise<WorktreeCleanup> {
  const keep = (reason: RetainReason, message: string): WorktreeCleanup => ({
    worktree,
    status: 'retained',
    reason,
    message,
  });
  if (!confirmedStopped) return keep('active-or-unknown', '未能确认此轮所有会话和作业已停止。');
  try {
    const repo = await canonicalRepositoryRoot(worktree.repositoryPath);
    if (!path.isAbsolute(worktree.worktreePath)) return keep('unsafe', '工作树路径不是绝对路径。');
    const stats = await lstat(worktree.worktreePath).catch((error: unknown) => {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null;
      throw error;
    });
    if (!stats) return { worktree, status: 'absent' };
    if (!stats.isDirectory() || stats.isSymbolicLink())
      return keep('unsafe', '工作树路径不是普通目录。');
    const checkout = await realpath(worktree.worktreePath);
    const git = deliveryGit(repo);
    const branch = await localBranchRef(git, worktree.branch);
    const registration = (await registeredWorktrees(git)).find((tree) => tree.path === checkout);
    if (
      !registration ||
      registration.primary ||
      registration.branch !== branch ||
      checkout === repo
    )
      return keep('unsafe', '该路径不是此轮所属的已注册工作树。');
    if (registration.locked) return keep('locked', '工作树已锁定。');
    const treeGit = deliveryGit(checkout);
    // Origin, path and full commit all need to match; never trust a stale registration alone.
    const commonDir = async (cwd: string) =>
      realpath(
        (
          await deliveryGit(cwd).exec(['rev-parse', '--path-format=absolute', '--git-common-dir'])
        ).stdout.trimEnd()
      );
    if (
      (await canonicalRepositoryRoot(checkout)) !== checkout ||
      (await commonDir(checkout)) !== (await commonDir(repo)) ||
      (await treeGit.exec(['symbolic-ref', 'HEAD'])).stdout.trimEnd() !== branch
    )
      return keep('unsafe', '工作树当前的仓库或分支不匹配。');
    const status = await treeGit.exec([
      'status',
      '--porcelain=v1',
      '-z',
      '--untracked-files=all',
      '--ignored=matching',
      '--ignore-submodules=none',
    ]);
    if (status.stdout) return keep('dirty', '保留含未提交、未跟踪或忽略文件的工作树。');
    return {
      worktree,
      status: 'can-clean',
      head: await fullCommit(treeGit, 'HEAD'),
      canonicalPath: checkout,
    };
  } catch (error) {
    return keep('git-error', error instanceof Error ? error.message : '工作树状态无法核对。');
  }
}

/** Host must hold a lease that prevents restarting the discarded attempt until this returns. */
export async function cleanupRollbackWorktree(
  worktree: RollbackWorktree,
  confirmedStopped: boolean
): Promise<WorktreeCleanup> {
  const first = await inspectRollbackWorktree(worktree, confirmedStopped);
  if (first.status !== 'can-clean') return first;
  try {
    for (const commit of new Set([first.head, ...worktree.deliveredCommits])) {
      await retainCommit({
        requirementId: worktree.requirementId,
        repositoryPath: worktree.repositoryPath,
        commit,
      });
    }
    const current = await inspectRollbackWorktree(worktree, confirmedStopped);
    if (current.status !== 'can-clean') return current;
    if (current.head !== first.head || current.canonicalPath !== first.canonicalPath) {
      return {
        worktree,
        status: 'retained',
        reason: 'unsafe',
        message: '工作树提交在清理期间发生变化。',
      };
    }
    const repo = await canonicalRepositoryRoot(worktree.repositoryPath);
    // No --force, no recursive removal, no branch removal. Git provides a final dirty check.
    await deliveryGit(repo).exec(['worktree', 'remove', '--', current.canonicalPath]);
    return { worktree, status: 'cleaned' };
  } catch (error) {
    return {
      worktree,
      status: 'retained',
      reason: 'git-error',
      message: error instanceof Error ? error.message : 'Git 无法安全清理工作树。',
    };
  }
}
