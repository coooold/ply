import { realpath, stat } from 'node:fs/promises';
import { isAbsolute, relative } from 'node:path';
import type { GitBranchRef } from '@ply/core/runtimes/git/api';
import { createBoundExec } from '@ply/core/services/exec/api';

export const commitPattern = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;

export function workspaceGit(path: string, options: { sterile?: boolean } = {}) {
  // Desktop operations are local only. Ambient git overrides must never select a
  // different repository, object database, hooks directory or working tree.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !/^GIT_/iu.test(name))
  );
  const git = createBoundExec({
    file: 'git',
    cwd: path,
    env: {
      ...env,
      LC_ALL: 'C',
      GIT_TERMINAL_PROMPT: '0',
      GIT_NO_REPLACE_OBJECTS: '1',
      GIT_GRAFT_FILE: '/dev/null',
      GIT_NO_LAZY_FETCH: '1',
      ...(options.sterile
        ? {
            GIT_CONFIG_NOSYSTEM: '1',
            GIT_CONFIG_GLOBAL: '/dev/null',
            GIT_ATTR_NOSYSTEM: '1',
            GIT_ALLOW_PROTOCOL: 'file',
          }
        : {}),
    },
  });
  return async (args: string[], signal?: AbortSignal) => {
    signal?.throwIfAborted();
    const { stdout } = await git.exec(
      [
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'commit.gpgSign=false',
        ...(options.sterile ? ['-c', 'core.attributesFile=/dev/null'] : []),
        ...args,
      ],
      { signal, timeoutMs: 60_000 }
    );
    return stdout.trimEnd();
  };
}

export async function resolveRepository(path: string, signal?: AbortSignal): Promise<string> {
  if (!isAbsolute(path)) throw new Error('请选择本机 Git 仓库根目录。');
  const canonical = await realpath(path);
  const top = await workspaceGit(canonical)(['rev-parse', '--show-toplevel'], signal);
  if ((await realpath(top)) !== canonical) throw new Error('请选择 Git 仓库根目录，而非子目录。');
  return canonical;
}

export async function resolveRepositoryIdentity(
  path: string,
  signal?: AbortSignal
): Promise<string> {
  const canonical = await resolveRepository(path, signal);
  const common = await workspaceGit(canonical)(
    ['rev-parse', '--path-format=absolute', '--git-common-dir'],
    signal
  );
  return realpath(common);
}

export async function assertBranchName(
  path: string,
  name: string,
  signal?: AbortSignal
): Promise<void> {
  if (
    !name ||
    name.length > 240 ||
    name.startsWith('-') ||
    name === 'HEAD' ||
    name.startsWith('refs/')
  ) {
    throw new Error('分支名不合法。');
  }
  await workspaceGit(path)(['check-ref-format', 'refs/heads/' + name], signal);
}

export async function resolveRepositoryBaseline(
  path: string,
  source: GitBranchRef,
  signal?: AbortSignal
) {
  const repository = await resolveRepository(path, signal);
  await assertBranchName(repository, source.branch, signal);
  const prefix =
    source.type === 'local' ? 'refs/heads/' : 'refs/remotes/' + source.remote.name + '/';
  const ref = prefix + source.branch;
  await workspaceGit(repository)(['check-ref-format', ref], signal);
  const commit = await workspaceGit(repository)(
    ['rev-parse', '--verify', '--end-of-options', ref + '^{commit}'],
    signal
  );
  if (!commitPattern.test(commit)) throw new Error('来源分支没有可以锁定的提交。');
  return commit;
}

export async function assertCommit(path: string, commit: string) {
  if (!commitPattern.test(commit)) throw new Error('必须提供完整提交 SHA，不能使用分支。');
  const actual = await workspaceGit(path)([
    'rev-parse',
    '--verify',
    '--end-of-options',
    commit + '^{commit}',
  ]);
  if (actual !== commit) throw new Error('给定版本不是此仓库中的提交。');
}

export function safeModulePaths(paths: string[]): string[] {
  return paths.map((path) => {
    if (path === '.') return path;
    if (
      !path ||
      isAbsolute(path) ||
      path.includes('\\') ||
      path.includes(':') ||
      /[\x00-\x1F]/u.test(path) ||
      path
        .split('/')
        .some((part) => !part || part === '.' || part === '..' || part.toLowerCase() === '.git')
    ) {
      throw new Error('模块必须是仓库中的相对目录。');
    }
    return path;
  });
}

export async function assertInCheckout(checkout: string, module: string): Promise<void> {
  const directory = await realpath(checkout + '/' + module);
  if (!(await stat(directory)).isDirectory()) throw new Error('模块路径必须是目录。');
  const fromRoot = relative(await realpath(checkout), directory);
  if (isAbsolute(fromRoot) || fromRoot === '..' || fromRoot.startsWith('../')) {
    throw new Error('模块目录不能指向此工作树以外的位置。');
  }
}
