import type { Project } from '@core/primitives/projects/api';
import type { WorkbenchCreate, WorkbenchPrepare } from '../api/workbench-contract';
import {
  assertBranchName,
  resolveRepositoryBaseline,
  resolveRepositoryIdentity,
  safeModulePaths,
  workspaceGit,
} from './host/git';

export type LoadWorkbenchProject = (
  id: string
) => Promise<Pick<Project, 'id' | 'type' | 'path' | 'repositoryWorkspaceId'> | null | undefined>;

/** Trust project membership from the desktop, never a renderer-supplied cwd or commit. */
export async function resolveWorkbenchBaselines<
  Selection extends WorkbenchPrepare['projects'][number],
>(selections: readonly Selection[], load: LoadWorkbenchProject, signal?: AbortSignal) {
  const identities = new Set<string>();
  return Promise.all(
    selections.map(async (selection) => {
      signal?.throwIfAborted();
      const project = await load(selection.projectId);
      if (
        !project ||
        project.id !== selection.projectId ||
        project.type !== 'local' ||
        !project.repositoryWorkspaceId
      )
        throw new Error('参与项目必须是已就绪的本地 Git 仓库。');
      const path = project.path;
      const identity = await resolveRepositoryIdentity(path, signal);
      if (identities.has(identity)) throw new Error('同一 Git 仓库不能作为多个参与项目。');
      identities.add(identity);
      const baselineCommit = await resolveRepositoryBaseline(path, selection.sourceBranch, signal);
      if (selection.expectedBaselineCommit && selection.expectedBaselineCommit !== baselineCommit)
        throw new Error('原始分支已有新提交，请刷新后确认基线。');
      return {
        selection,
        project,
        repositoryId: project.repositoryWorkspaceId,
        path,
        baselineCommit,
      };
    })
  );
}

export function workbenchBranchConflicts(name: string, other: string): boolean {
  // On macOS, simultaneously materializing refs that differ only in case can fail.
  const a = name.toLowerCase();
  const b = other.toLowerCase();
  return a === b || a.startsWith(b + '/') || b.startsWith(a + '/');
}

export async function listWorkbenchBranches(path: string, signal?: AbortSignal): Promise<string[]> {
  const git = workspaceGit(path);
  const [refs, remotes] = await Promise.all([
    git(['for-each-ref', '--format=%(refname)', 'refs/heads/', 'refs/remotes/'], signal),
    git(['remote'], signal),
  ]);
  const remotePrefixes = remotes
    .split('\n')
    .filter(Boolean)
    .map((remote) => 'refs/remotes/' + remote + '/')
    .sort((a, b) => b.length - a.length);
  return refs.split('\n').flatMap((ref) => {
    const local = 'refs/heads/';
    if (ref.startsWith(local)) return [ref.slice(local.length)];
    const remote = remotePrefixes.find((prefix) => ref.startsWith(prefix));
    // Ref namespaces can remain after a remote is removed or be manually fetched.
    const branch = remote ? ref.slice(remote.length) : ref.split('/').slice(3).join('/');
    return branch && branch !== 'HEAD' ? [branch] : [];
  });
}

export async function bindWorkbenchProjects(request: WorkbenchCreate, load: LoadWorkbenchProject) {
  const baselines = await resolveWorkbenchBaselines(request.projects, load);
  return Promise.all(
    baselines.map(async ({ selection, project, repositoryId, path, baselineCommit }) => {
      await assertBranchName(path, selection.integrationBranch);
      if (
        (await listWorkbenchBranches(path)).some((name) =>
          workbenchBranchConflicts(selection.integrationBranch, name)
        )
      )
        throw new Error('需求集成分支已存在，请使用专属的新分支名。');
      if (request.strategy === 'mainline') {
        if (!selection.targetBranch || selection.targetBranch === selection.integrationBranch)
          throw new Error('合入主干策略需要独立的目标分支。');
        await resolveRepositoryBaseline(path, { type: 'local', branch: selection.targetBranch });
      }
      const modules = safeModulePaths(selection.modules ?? []);
      for (const module of modules) {
        if (
          module !== '.' &&
          (await workspaceGit(path)(['cat-file', '-t', baselineCommit + ':' + module])) !== 'tree'
        )
          throw new Error('选定的服务模块在基线版本中不是目录。');
      }
      return {
        projectId: project.id,
        repositoryId,
        baselineCommit,
        integrationBranch: selection.integrationBranch,
        ...(request.strategy === 'mainline' && selection.targetBranch
          ? { targetBranch: selection.targetBranch }
          : {}),
        modules,
      };
    })
  );
}
