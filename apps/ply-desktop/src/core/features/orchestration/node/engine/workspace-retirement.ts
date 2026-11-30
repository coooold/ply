import { lstat, mkdir, open, readFile, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { createBoundExec, ExecError } from '@ply/core/services/exec/api';
import { KeyedMutex } from '@ply/shared/concurrency';
import { z } from 'zod';
import { PluginError } from '../../api/plugins/protocol';
import {
  canonicalRepositoryRoot,
  deliveryGit,
  localBranchRef,
  refCommit,
  registeredWorktrees,
} from '../delivery/git-retention';
import {
  assertCommit,
  resolveRepository,
  resolveRepositoryIdentity,
  workspaceGit,
} from '../host/git';
import type { AttemptWorkspace } from '../host/jobs';
import type { WorkbenchTaskPort } from '../host/workbench-host';

const privateId = z.uuid();
const privateBranch = z.string().regex(/^ply\/workbench\/[0-9a-f]{64}$/u);
const allocationSchema = z.strictObject({
  version: z.literal(1),
  id: privateId,
  branch: privateBranch,
  repositoryId: z.string().min(1),
  projectId: z.string().min(1),
  repositoryPath: z.string().refine(isAbsolute),
  baselineCommit: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u),
  path: z.string().refine(isAbsolute),
});
type Allocation = z.infer<typeof allocationSchema>;

const missing = (error: unknown) =>
  error instanceof Error && 'code' in error && error.code === 'ENOENT';
const exists = (path: string) =>
  lstat(path).catch((error: unknown) => {
    if (missing(error)) return null;
    throw error;
  });

async function persist(path: string, value: string) {
  const file = await open(path, 'wx', 0o600);
  try {
    await file.writeFile(value, 'utf8');
    await file.sync();
  } finally {
    await file.close();
  }
}

/** A fresh local cwd/FD check supplements the host lease; any error retains the tree. */
export async function noLocalProcessInWorktree(path: string): Promise<boolean> {
  if (process.platform !== 'darwin') return false;
  const lsof = createBoundExec({ file: '/usr/sbin/lsof', cwd: dirname(path) });
  try {
    await lsof.exec(['-n', '-P', '+D', path], { timeoutMs: 10_000, maxBuffer: 64 * 1024 });
    return false;
  } catch (error) {
    return (
      error instanceof ExecError &&
      error.exitCode === 1 &&
      error.stdout.length === 0 &&
      error.stderr.length === 0
    );
  }
}

/**
 * Integration-only checkouts never enter the desktop task or workspace registry.
 * These paths are not sent to the renderer (except conflicts, which the host
 * cannot lease). This is intentionally NOT a lease for normal task worktrees.
 */
export function createPrivateIntegrationWorkspaces(
  root: string,
  checkProcess: (path: string) => Promise<boolean> = noLocalProcessInWorktree
) {
  if (!isAbsolute(root)) throw new Error('私有整合目录必须使用宿主绝对路径。');
  const lanes = new KeyedMutex();

  async function directory(create: boolean) {
    if (create) await mkdir(root, { recursive: true, mode: 0o700 });
    const stats = await lstat(root);
    if (
      !stats.isDirectory() ||
      stats.isSymbolicLink() ||
      stats.uid !== process.getuid?.() ||
      (stats.mode & 0o077) !== 0
    ) {
      throw new PluginError('SCOPE_DENIED', '无法确认私有整合目录由当前宿主独占。');
    }
    return realpath(root);
  }

  const paths = (dir: string, id: string) => ({
    checkout: join(dir, id),
    manifest: join(dir, id + '.json'),
    retired: join(dir, id + '.retired'),
  });

  const allocate: WorkbenchTaskPort['allocate'] = async ({
    repository,
    id: rawId,
    branch: rawBranch,
    baselineCommit,
    signal,
  }) => {
    const id = privateId.parse(rawId);
    const branch = privateBranch.parse(rawBranch);
    return lanes.runExclusive(id, async () => {
      signal.throwIfAborted();
      const dir = await directory(true);
      const { checkout, manifest, retired } = paths(dir, id);
      if (await exists(retired)) throw new PluginError('STALE_ATTEMPT', '本轮私有整合树已封存。');
      const repositoryPath = await resolveRepository(repository.path);
      if (repositoryPath !== repository.path) {
        throw new PluginError('SCOPE_DENIED', '整合仓库已脱离锁定路径。');
      }
      await assertCommit(repositoryPath, baselineCommit);
      // A pre-existing path or branch is never adopted, even if coherent.
      if ((await exists(checkout)) || (await exists(manifest))) {
        throw new PluginError('RECONCILIATION_REQUIRED', '既有私有整合树，需人工核对。');
      }
      const git = workspaceGit(repositoryPath, { sterile: true });
      const ref = await git(
        ['for-each-ref', '--format=%(refname)', 'refs/heads/' + branch],
        signal
      );
      if (ref) throw new PluginError('SCOPE_DENIED', '私有整合分支已被占用。');
      const allocation = allocationSchema.parse({
        version: 1,
        id,
        branch,
        repositoryPath,
        projectId: repository.projectId,
        repositoryId: repository.repositoryId,
        baselineCommit,
        path: checkout,
      });
      await persist(manifest, JSON.stringify(allocation));
      // Register a normal Git linked worktree, but no task, renderer route or shell.
      await git(['worktree', 'add', '-b', branch, '--', checkout, baselineCommit], signal);
      return { workspaceId: id, path: checkout };
    });
  };

  async function withStoppedWorkspace<T>(
    workspace: AttemptWorkspace,
    operation: () => Promise<T>,
    confirmStopped: (workspace: AttemptWorkspace) => Promise<boolean>,
    { allowMissing = false }: { allowMissing?: boolean } = {}
  ): Promise<T | null> {
    if (workspace.provenance !== 'engine-private' || workspace.conversationId) return null;
    const identity = privateId.safeParse(workspace.workspaceId);
    if (!identity.success || workspace.taskId !== identity.data) return null;
    const id = identity.data;
    return lanes.runExclusive(id, async () => {
      try {
        const dir = await directory(false);
        const { checkout, manifest, retired } = paths(dir, id);
        const man = await lstat(manifest);
        if (
          !man.isFile() ||
          man.isSymbolicLink() ||
          man.uid !== process.getuid?.() ||
          (man.mode & 0o077) !== 0 ||
          man.size > 16_384
        )
          return null;
        const expected: Allocation = allocationSchema.parse(
          JSON.parse(await readFile(manifest, 'utf8'))
        );
        if (
          expected.id !== id ||
          expected.path !== checkout ||
          expected.path !== workspace.path ||
          expected.branch !== workspace.branch ||
          expected.baselineCommit !== workspace.baselineCommit ||
          expected.repositoryPath !== workspace.repositoryPath ||
          expected.repositoryId !== workspace.repositoryId ||
          expected.projectId !== workspace.projectId
        )
          return null;
        const stat = await exists(checkout);
        if (
          stat
            ? !stat.isDirectory() ||
              stat.isSymbolicLink() ||
              (await realpath(checkout)) !== checkout
            : !allowMissing
        )
          return null;
        // The durable job must report success and no possibility of reopen. An
        // unknown, dispatched-only or visibly exposed job is not safe to retire.
        if (!(await confirmStopped(workspace)) || (stat && !(await checkProcess(checkout))))
          return null;
        const tombstone = await exists(retired);
        if (!tombstone) await persist(retired, id);
        else if (
          !tombstone.isFile() ||
          tombstone.isSymbolicLink() ||
          tombstone.uid !== process.getuid?.() ||
          (tombstone.mode & 0o077) !== 0 ||
          (await readFile(retired, 'utf8')) !== id
        )
          return null;
      } catch {
        return null;
      }
      // Caller's Git adapter rechecks membership, cleanliness and HEAD, pins
      // history, then uses git worktree remove without --force.
      return operation();
    });
  }

  /** Explicit deletion can also remove the branch left by rollback retirement. */
  async function deleteWorkspace(
    workspace: AttemptWorkspace,
    confirmStopped: (workspace: AttemptWorkspace) => Promise<boolean>
  ) {
    const removed = await withStoppedWorkspace(
      workspace,
      async () => {
        const checkout = workspace.path;
        const present = await exists(checkout);
        const repository = await canonicalRepositoryRoot(workspace.repositoryPath);
        if (repository !== workspace.repositoryPath) throw new Error('整合仓库已脱离锁定路径。');
        const git = deliveryGit(repository);
        const branch = await localBranchRef(git, workspace.branch);
        const registration = (await registeredWorktrees(git)).find(({ path }) => path === checkout);
        if (
          (registration &&
            (registration.primary || registration.locked || registration.branch !== branch)) ||
          (present &&
            (!registration ||
              (await resolveRepositoryIdentity(checkout)) !==
                (await resolveRepositoryIdentity(repository)) ||
              (await workspaceGit(checkout)(['symbolic-ref', 'HEAD'])) !== branch))
        ) {
          throw new Error('私有整合树的仓库或分支已变更，未删除。');
        }
        if (registration) await git.exec(['worktree', 'remove', '--force', '--', checkout]);
        if ((await refCommit(git, branch)) !== undefined)
          await git.exec(['branch', '-D', '--', workspace.branch]);
        return true;
      },
      confirmStopped,
      { allowMissing: true }
    );
    if (!removed) throw new Error('无法确认私有整合树归属或仍有活动进程，未删除。');
  }

  return { allocate, withStoppedWorkspace, deleteWorkspace };
}
