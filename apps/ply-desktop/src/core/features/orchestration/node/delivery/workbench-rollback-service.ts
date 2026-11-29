import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { KeyedMutex } from '@ply/shared/concurrency';
import { redactSecrets } from '@ply/shared/logger';
import type { z } from 'zod';
import type { AppDb } from '@core/services/app-db/node/db';
import { sameRef } from '../../api/plugins/protocol';
import { candidateSetSchema, commitSchema } from '../../api/plugins/schemas';
import { activitySchema, type cleanupSchema, type revertSchema } from '../../api/rollback-activity';
import type { WorkflowState } from '../../api/workflow-state';
import type { AttemptWorkspace } from '../host/jobs';
import type { LoadWorkbenchProject } from '../workbench-bindings';
import { createWorkbenchRepository, type WorkbenchRequirement } from '../workbench-repository';
import { canonicalRepositoryRoot } from './git-retention';
import { verifyMainlineRevert } from './mainline-revert';
import {
  cleanupRollbackWorktree,
  inspectRollbackWorktree,
  type RollbackWorktree,
} from './rollback-worktrees';
export type WorkbenchCleanupRecord = z.infer<typeof cleanupSchema>;
export type WorkbenchRollbackActivity = z.infer<typeof activitySchema>;
export type WorkbenchRevertInput = Omit<
  z.infer<typeof revertSchema>,
  'targetHead' | 'pinRef' | 'recordedAt'
> & {
  requirementId: string;
};

type ActiveRequirement = Extract<WorkbenchRequirement<WorkflowState>, { kind: 'workflow' }>;

export type WorkbenchRollbackDependencies = {
  directory: string;
  db: AppDb;
  loadProject: LoadWorkbenchProject;
  readAttemptWorkspaces(
    scope: { requirementId: string; nodeId: string; attemptId: string },
    ids?: readonly string[]
  ): Promise<AttemptWorkspace[]>;
  /** Null means the host could not prove the execution is stopped and cannot relaunch. */
  withStoppedWorkspace?(
    workspace: AttemptWorkspace,
    operation: () => Promise<WorkbenchCleanupRecord>
  ): Promise<WorkbenchCleanupRecord | null>;
};

export function createWorkbenchRollbackService(options: WorkbenchRollbackDependencies) {
  const repo = createWorkbenchRepository<WorkflowState>(options.db);
  const lanes = new KeyedMutex();
  const file = (id: string) =>
    path.join(options.directory, createHash('sha256').update(id).digest('hex') + '.json');
  function requireWorkflow(requirementId: string): ActiveRequirement {
    const record = repo.get(requirementId);
    if (record?.kind !== 'workflow') throw new Error('找不到该需求的工作流回退记录。');
    return record;
  }

  async function read(requirementId: string): Promise<WorkbenchRollbackActivity> {
    const raw = await readFile(file(requirementId), 'utf8').catch((error: unknown) => {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
      throw error;
    });
    return raw === undefined
      ? { version: 1, attempts: [], cleanup: [], reverts: [] }
      : activitySchema.parse(JSON.parse(raw));
  }

  async function write(requirementId: string, record: WorkbenchRollbackActivity): Promise<void> {
    await mkdir(options.directory, { recursive: true, mode: 0o700 });
    const target = file(requirementId);
    const tmp = target + '.' + randomUUID();
    try {
      const draft = await open(tmp, 'wx', 0o600);
      try {
        await draft.writeFile(JSON.stringify(record));
        await draft.sync();
      } finally {
        await draft.close();
      }
      await rename(tmp, target);
    } finally {
      await rm(tmp, { force: true });
    }
  }

  async function projectRoot(record: ActiveRequirement, repositoryId: string, projectId?: string) {
    const binding = record.projects.find(
      (item) =>
        item.repositoryId === repositoryId &&
        (projectId === undefined || projectId === item.projectId)
    );
    if (!binding) throw new Error('工作树不属于需求的参与仓库。');
    const project = await options.loadProject(binding.projectId);
    if (
      !project ||
      project.type !== 'local' ||
      project.id !== binding.projectId ||
      project.repositoryWorkspaceId !== binding.repositoryId
    )
      throw new Error('需求与项目仓库的绑定已变化。');
    return { binding, repositoryPath: await canonicalRepositoryRoot(project.path) };
  }

  async function worktreeFor(
    record: ActiveRequirement,
    attemptId: string,
    workspace: AttemptWorkspace
  ) {
    const { repositoryPath } = await projectRoot(
      record,
      workspace.repositoryId,
      workspace.projectId
    );
    if (repositoryPath !== (await canonicalRepositoryRoot(workspace.repositoryPath)))
      throw new Error('工作树的原始仓库与当前绑定不一致。');
    const refs = record.state.deliveries
      .filter((delivery) => delivery.attemptId === attemptId)
      .flatMap((delivery) => Object.values(delivery.outputs).flat())
      .filter((ref) => ref.kind === 'repo.commit');
    const deliveredCommits = refs.flatMap((ref) => {
      const commit = commitSchema.parse(
        record.state.artifacts.find((row) => sameRef(row.ref, ref))?.value
      );
      if (commit.repositoryId !== workspace.repositoryId)
        throw new Error('工作树的交付与仓库不一致。');
      return [commit.commit];
    });
    return {
      requirementId: record.id,
      attemptId,
      repositoryPath,
      worktreePath: workspace.path,
      branch: workspace.branch,
      deliveredCommits,
    } satisfies RollbackWorktree;
  }

  async function inspect(
    record: ActiveRequirement,
    attemptIds: readonly string[],
    remove: boolean,
    existing: WorkbenchCleanupRecord[] = []
  ) {
    const result: WorkbenchCleanupRecord[] = [];
    // Input order is already reverse topological (downstream first).
    for (const attemptId of attemptIds) {
      const attempt = record.state.attempts.find((row) => row.id === attemptId);
      if (!attempt) continue;
      const { nodeId } = attempt;
      const type = record.state.template.nodes.find((node) => node.id === nodeId)?.type;
      const operations = record.state.operations.filter((op) => op.attemptId === attemptId);
      if (
        type !== 'ply.repo-task' &&
        type !== 'ply.repo-integrate' &&
        !operations.some((op) => op.service === 'repo.task' || op.service === 'repo.integrate')
      )
        continue;
      const known = operations.flatMap((op) => (op.result ? [op.result.id] : []));
      // If any operation lacks the DB acknowledgement, the host may already have
      // persisted its workspace; refresh only this immutable attempt's ledger.
      const ids = known.length && operations.every((op) => op.result) ? known : undefined;
      const scope = { requirementId: record.id, nodeId, attemptId };
      const pendingUnknown = (reason: string) =>
        result.push({ attemptId, nodeId, status: 'pending', reason });
      try {
        const workspaces = await options.readAttemptWorkspaces(scope, ids);
        if (!workspaces.length) {
          const observed = existing.filter((item) => item.attemptId === attemptId);
          if (observed.length) result.push(...observed);
          else if (operations.length) pendingUnknown('作业已登记，但工作树路径尚未确认。');
          continue;
        }
        const touched = new Set<string>();
        for (const workspace of workspaces) {
          if (touched.has(workspace.workspaceId)) continue;
          touched.add(workspace.workspaceId);
          const base = {
            attemptId,
            nodeId,
            workspaceId: workspace.workspaceId,
            projectId: workspace.projectId,
            repositoryId: workspace.repositoryId,
          };
          const completed = existing.find(
            (item) =>
              item.workspaceId === workspace.workspaceId &&
              item.attemptId === attemptId &&
              (item.status === 'cleaned' || item.status === 'absent')
          );
          if (remove && completed) {
            result.push(completed);
            continue;
          }
          const pending = (reason: string): WorkbenchCleanupRecord => ({
            ...base,
            status: 'pending',
            reason,
          });
          try {
            if (
              workspace.requirementId !== scope.requirementId ||
              workspace.nodeId !== scope.nodeId ||
              workspace.attemptId !== scope.attemptId
            )
              throw new Error('工作树的持久归属与本轮回退范围不一致。');
            if (!path.isAbsolute(workspace.path))
              throw new Error('作业记录的工作树路径不是绝对路径。');
            // Observing a manual removal is not a deletion. It does not require
            // a live task/project or permission to retire an existing checkout.
            // lstat deliberately preserves a symlink, including a dangling one.
            const onDisk = await lstat(workspace.path).catch((error: unknown) => {
              if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null;
              throw error;
            });
            if (onDisk === null) {
              result.push({ ...base, status: 'absent', reason: '工作树已不存在。' });
              continue;
            }
            const tree = await worktreeFor(record, attemptId, workspace);
            const inspection = await inspectRollbackWorktree(tree, true);
            if (inspection.status === 'retained') result.push(pending(inspection.message));
            else if (inspection.status === 'absent')
              result.push({ ...base, status: 'absent', reason: '工作树已不存在。' });
            else if (!remove)
              result.push(pending('目录干净；确认执行停止且不会重新打开后可清理。'));
            else if (
              record.state.active[nodeId] === attemptId ||
              !['delivered', 'failed', 'cancelled'].includes(attempt.status)
            )
              result.push(pending('本轮执行未完全撤销或尚未停止。'));
            else {
              const cleaned = await options.withStoppedWorkspace?.(workspace, async () => {
                const current = requireWorkflow(record.id);
                if (current.state.active[nodeId] === attemptId)
                  return pending('该批次已重新采用，保留工作树。');
                const action = await cleanupRollbackWorktree(tree, true);
                if (action.status === 'cleaned')
                  return { ...base, status: 'cleaned', reason: '提交已保留，工作树已安全回收。' };
                if (action.status === 'absent')
                  return { ...base, status: 'absent', reason: '工作树已不存在。' };
                return pending(action.status === 'retained' ? action.message : '工作树未清理。');
              });
              result.push(
                cleaned ??
                  pending('无法确认工作树不会重开。可在停止使用后手动安全移除，再重试核对。')
              );
            }
          } catch (error) {
            result.push(
              pending(redactSecrets(error instanceof Error ? error.message : '无法核对工作树。'))
            );
          }
        }
      } catch (error) {
        const stable = existing.filter(
          (item) => item.attemptId === attemptId && item.status !== 'pending'
        );
        result.push(...stable);
        if (
          !stable.length ||
          existing.some((item) => item.attemptId === attemptId && item.status === 'pending')
        )
          pendingUnknown(
            redactSecrets(error instanceof Error ? error.message : '无法读取工作树记录。')
          );
      }
    }
    return result;
  }

  async function recover(requirementId: string): Promise<WorkbenchRollbackActivity> {
    return lanes.runExclusive(requirementId, async () => {
      const record = requireWorkflow(requirementId);
      const saved = await read(requirementId);
      const attempts = [
        ...new Set([
          ...saved.attempts,
          ...record.state.revisions.flatMap((revision) =>
            revision.kind === 'rollback' ? (revision.attemptIds ?? []) : []
          ),
        ]),
      ];
      if (!attempts.length) return saved;
      const cleanup = await inspect(record, attempts, true, saved.cleanup);
      const updated = { ...saved, attempts, cleanup };
      if (JSON.stringify(saved) !== JSON.stringify(updated)) await write(requirementId, updated);
      return updated;
    });
  }

  async function recordRollback(requirementId: string, attemptIds: readonly string[]) {
    await lanes.runExclusive(requirementId, async () => {
      const record = requireWorkflow(requirementId);
      const discarded = new Set(
        record.state.revisions.flatMap((revision) =>
          revision.kind === 'rollback' ? (revision.attemptIds ?? []) : []
        )
      );
      if (attemptIds.some((id) => !discarded.has(id)))
        throw new Error('只能回收已确认回退的执行批次。');
      const saved = await read(requirementId);
      await write(requirementId, {
        ...saved,
        attempts: [...new Set([...saved.attempts, ...attemptIds])],
      });
    });
    return recover(requirementId);
  }

  async function recordMainlineRevert(
    input: WorkbenchRevertInput
  ): Promise<WorkbenchRollbackActivity> {
    return lanes.runExclusive(input.requirementId, async () => {
      const record = requireWorkflow(input.requirementId);
      if (record.strategy !== 'merge-to-target') throw new Error('该需求未采用合入主干策略。');
      const note = input.note.trim();
      if (!note || note.length > 8000) throw new Error('需要说明主干撤销变更的原因。');
      const state = record.state;
      const delivery = state.deliveries.find((item) => item.id === input.deliveryId);
      const signedCandidate =
        delivery?.candidate ??
        Object.values(delivery?.outputs ?? {})
          .flat()
          .find((ref) => ref.kind === 'repo.commit');
      if (
        !signedCandidate ||
        !state.decisions.some(
          (item) => item.deliveryId === input.deliveryId && item.kind === 'accepted'
        ) ||
        !state.revisions.some(
          (item) =>
            item.kind === 'rollback' &&
            (item.fromDeliveryId === input.deliveryId ||
              (delivery && item.attemptIds?.includes(delivery.attemptId)))
        )
      )
        throw new Error('只能为已回退的签收交付登记主干撤销。');
      const value = state.artifacts.find((artifact) =>
        sameRef(artifact.ref, signedCandidate)
      )?.value;
      const commits =
        signedCandidate.kind === 'repo.commit'
          ? [commitSchema.parse(value)]
          : candidateSetSchema.parse(value).candidates;
      const signed = commits.find((item) => item.repositoryId === input.repositoryId);
      const { binding, repositoryPath } = await projectRoot(record, input.repositoryId);
      if (!signed || !binding.targetBranch) throw new Error('该签收版本未包括此目标仓库。');
      const saved = await read(input.requirementId);
      const existing = saved.reverts.find(
        (item) =>
          item.deliveryId === input.deliveryId &&
          item.repositoryId === input.repositoryId &&
          item.revertCommit === input.revertCommit
      );
      if (existing) {
        if (existing.mergedCommit !== input.mergedCommit || existing.note !== note)
          throw new Error('该撤销版本已登记，不能更改原记录。');
        return saved;
      }
      const actual = await verifyMainlineRevert({
        ...input,
        repositoryPath,
        targetBranch: binding.targetBranch,
        signedCommit: signed.commit,
      });
      const row = {
        repositoryId: input.repositoryId,
        deliveryId: input.deliveryId,
        mergedCommit: input.mergedCommit,
        revertCommit: actual.actualCommit,
        note,
        targetHead: actual.targetHead,
        pinRef: actual.pinRef,
        recordedAt: new Date().toISOString(),
      };
      const updated = { ...saved, reverts: [...saved.reverts, row] };
      await write(input.requirementId, updated);
      return updated;
    });
  }

  return {
    read,
    recover,
    recordRollback,
    recordMainlineRevert,
    preview: (requirementId: string, attemptIds: readonly string[]) =>
      inspect(requireWorkflow(requirementId), attemptIds, false),
  };
}
