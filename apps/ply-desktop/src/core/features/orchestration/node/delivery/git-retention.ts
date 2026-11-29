import { createHash } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { createBoundExec, ExecError, type BoundExec } from '@ply/core/services/exec/api';

const commitPattern = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u;

export function assertCommit(commit: string): void {
  if (!commitPattern.test(commit)) throw new Error('交付版本必须是完整的 Git 提交 ID。');
}

export function deliveryGit(cwd: string): BoundExec {
  // Inherited Git overrides can redirect checkout-specific commands even when cwd is correct.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))
  );
  return createBoundExec({
    file: 'git',
    cwd,
    env: {
      ...env,
      LC_ALL: 'C',
      GIT_CONFIG_COUNT: '2',
      GIT_CONFIG_KEY_0: 'core.hooksPath',
      GIT_CONFIG_VALUE_0: '/dev/null',
      GIT_CONFIG_KEY_1: 'core.fsmonitor',
      GIT_CONFIG_VALUE_1: 'false',
      GIT_TERMINAL_PROMPT: '0',
      GIT_NO_REPLACE_OBJECTS: '1',
      GIT_GRAFT_FILE: '/dev/null',
      GIT_OPTIONAL_LOCKS: '0',
      GIT_NO_LAZY_FETCH: '1',
    },
  });
}

export async function canonicalRepositoryRoot(repositoryPath: string): Promise<string> {
  if (!path.isAbsolute(repositoryPath)) throw new Error('预期绝对仓库路径。');
  const root = await realpath(repositoryPath);
  const reported = (
    await deliveryGit(root).exec(['rev-parse', '--show-toplevel'])
  ).stdout.trimEnd();
  if ((await realpath(reported)) !== root) throw new Error('路径不是 Git 仓库根目录。');
  return root;
}

export async function fullCommit(git: BoundExec, revision: string): Promise<string> {
  const commit = (
    await git.exec(['rev-parse', '--verify', '--end-of-options', `${revision}^{commit}`])
  ).stdout.trim();
  assertCommit(commit);
  return commit;
}

export async function hasAncestor(
  git: BoundExec,
  ancestor: string,
  descendant: string
): Promise<boolean> {
  assertCommit(ancestor);
  assertCommit(descendant);
  try {
    await git.exec(['merge-base', '--is-ancestor', ancestor, descendant]);
    return true;
  } catch (error) {
    if (error instanceof ExecError && error.exitCode === 1) return false;
    throw error;
  }
}

export async function localBranchRef(git: BoundExec, branch: string): Promise<string> {
  if (!branch || branch.startsWith('-') || branch.startsWith('refs/'))
    throw new Error('预期本地分支短名。');
  const ref = `refs/heads/${branch}`;
  await git.exec(['check-ref-format', ref]);
  return ref;
}

export async function refCommit(git: BoundExec, ref: string): Promise<string | undefined> {
  try {
    await git.exec(['symbolic-ref', '--quiet', '--no-recurse', ref]);
    throw new Error('交付分支和保留引用不能是符号链接。');
  } catch (error) {
    if (!(error instanceof ExecError && error.exitCode === 1)) throw error;
  }
  try {
    const commit = (await git.exec(['show-ref', '--verify', '--hash', '--', ref])).stdout.trim();
    assertCommit(commit);
    return commit;
  } catch (error) {
    if (
      error instanceof ExecError &&
      (error.exitCode === 1 || (error.exitCode === 128 && /not a valid ref/u.test(error.stderr)))
    )
      return undefined;
    throw error;
  }
}

export type RetainCommitInput = { requirementId: string; repositoryPath: string; commit: string };

export function retentionRef(requirementId: string, commit: string): string {
  assertCommit(commit);
  if (!requirementId) throw new Error('缺少需求标识。');
  const requirementKey = createHash('sha256').update(requirementId).digest('hex');
  return `refs/ply/requirements/${requirementKey}/commits/${commit}`;
}

/** Pin by full object ID, never overwrite a different object behind an existing history ref. */
export async function retainCommit(input: RetainCommitInput): Promise<string> {
  const ref = retentionRef(input.requirementId, input.commit);
  const git = deliveryGit(await canonicalRepositoryRoot(input.repositoryPath));
  if ((await fullCommit(git, input.commit)) !== input.commit)
    throw new Error('交付 ID 必须直接指向提交。');
  const current = await refCommit(git, ref);
  if (current === input.commit) return ref;
  if (current !== undefined) throw new Error('交付保留引用与原提交不一致。');
  try {
    await git.exec([
      'update-ref',
      '--no-deref',
      ref,
      input.commit,
      '0'.repeat(input.commit.length),
    ]);
  } catch (error) {
    if ((await refCommit(git, ref)) !== input.commit) throw error;
  }
  return ref;
}

export type WorktreeEntry = {
  path: string;
  head?: string;
  branch?: string;
  primary: boolean;
  locked: boolean;
};

export async function registeredWorktrees(git: BoundExec): Promise<WorktreeEntry[]> {
  const output = (await git.exec(['worktree', 'list', '--porcelain', '-z'])).stdout;
  const entries: WorktreeEntry[] = [];
  let current: WorktreeEntry | undefined;
  for (const field of output.split('\0')) {
    if (field.startsWith('worktree ')) {
      current = { path: field.slice(9), primary: entries.length === 0, locked: false };
      entries.push(current);
    } else if (current && field.startsWith('HEAD ')) {
      current.head = field.slice(5);
    } else if (current && field.startsWith('branch ')) {
      current.branch = field.slice(7);
    } else if (current && (field === 'locked' || field.startsWith('locked '))) {
      current.locked = true;
    }
  }
  return entries;
}

export type AdvanceIntegrationInput = RetainCommitInput & {
  integrationBranch: string;
  /** Prior accepted commit, or the baseline when creating the branch. */
  expectedPrevious: string;
  /** Only for replacing an exact, durably accepted commit; the old object is pinned. */
  replaceAccepted?: boolean;
};

/** Update only a dedicated, unchecked-out integration branch with an exact CAS. */
export async function advanceIntegrationBranch(input: AdvanceIntegrationInput): Promise<void> {
  assertCommit(input.expectedPrevious);
  assertCommit(input.commit);
  const git = deliveryGit(await canonicalRepositoryRoot(input.repositoryPath));
  const ref = await localBranchRef(git, input.integrationBranch);
  const previous = await refCommit(git, ref);
  if (previous === input.commit) {
    await retainCommit(input);
    return;
  }
  if (previous !== undefined && previous !== input.expectedPrevious)
    throw new Error('需求集成分支已发生变化，不能覆盖。');
  const replaceAccepted = input.replaceAccepted === true && previous === input.expectedPrevious;
  if (!replaceAccepted && !(await hasAncestor(git, input.expectedPrevious, input.commit)))
    throw new Error('不能将需求集成分支推进到不包含既有基线的提交。');
  if ((await registeredWorktrees(git)).some((tree) => tree.branch === ref))
    throw new Error('需求集成分支已在工作树中检出，不能直接更新。');
  await retainCommit(input);
  if (replaceAccepted) await retainCommit({ ...input, commit: input.expectedPrevious });
  await git.exec([
    'update-ref',
    '--no-deref',
    ref,
    input.commit,
    previous ?? '0'.repeat(input.commit.length),
  ]);
}

/** Reads raw blob and mode changes without filters, external diff or merge drivers. */
export async function rawTreeChanges(git: BoundExec, from: string, to: string): Promise<Buffer> {
  assertCommit(from);
  assertCommit(to);
  return (
    await git.execBuffer([
      'diff-tree',
      '--no-ext-diff',
      '--no-textconv',
      '--no-renames',
      '--no-commit-id',
      '--no-abbrev',
      '-r',
      '--raw',
      '-z',
      from,
      to,
    ])
  ).stdout;
}

/** Exact touched-path comparison; supports non-UTF-8 Git paths losslessly. */
export async function exactChangesReachTarget(
  git: BoundExec,
  signedCommit: string,
  targetCommit: string
): Promise<boolean> {
  function index(output: Buffer) {
    const changes = new Map<string, Buffer>();
    for (let cursor = 0; cursor < output.length;) {
      const metadataEnd = output.indexOf(0, cursor);
      const pathEnd = metadataEnd >= 0 ? output.indexOf(0, metadataEnd + 1) : -1;
      if (metadataEnd < 0 || pathEnd < 0) throw new Error('无法核对 Git 原始路径改动。');
      changes.set(
        output.subarray(metadataEnd + 1, pathEnd).toString('base64'),
        output.subarray(cursor, metadataEnd)
      );
      cursor = pathEnd + 1;
    }
    return changes;
  }

  assertCommit(signedCommit);
  assertCommit(targetCommit);
  let base: string;
  try {
    base = (await git.exec(['merge-base', '--all', signedCommit, targetCommit])).stdout.trim();
  } catch (error) {
    if (error instanceof ExecError && error.exitCode === 1) return false;
    throw error;
  }
  if (base.includes('\n')) return false;
  assertCommit(base);
  const expected = index(await rawTreeChanges(git, base, signedCommit));
  if (!expected.size) return false;
  const actual = index(await rawTreeChanges(git, base, targetCommit));
  return [...expected].every(([pathKey, delta]) => actual.get(pathKey)?.equals(delta));
}
