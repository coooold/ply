import { KeyedMutex } from '@ply/shared/concurrency';
import type { AppDb } from '@core/services/app-db/node/db';
import { PluginError, sameRef, type Json, type Ref } from '../../api/plugins/protocol';
import {
  archiveSchema,
  candidateSetSchema,
  deliveryInspectRequestSchema,
  deliveryInspectResultSchema,
} from '../../api/plugins/schemas';
import {
  currentWorkflowArchive,
  selectedWorkflowDelivery,
  type WorkflowDelivery,
  type WorkflowState,
} from '../../api/workflow-state';
import type { HostRequest } from '../engine/engine';
import type { LoadWorkbenchProject } from '../workbench-bindings';
import {
  createWorkbenchRepository,
  type WorkbenchProject,
  type WorkbenchRequirement,
} from '../workbench-repository';
import {
  inspectDelivery,
  renderArchiveReport,
  type ArchiveHistoryEntry,
  type CandidateCommit,
  type DeliveryStrategy,
} from './archive';
import {
  advanceIntegrationBranch,
  canonicalRepositoryRoot,
  deliveryGit,
  hasAncestor,
  localBranchRef,
  refCommit,
} from './git-retention';
import type { WorkbenchRollbackActivity } from './workbench-rollback-service';

type ActiveRequirement = Extract<WorkbenchRequirement<WorkflowState>, { kind: 'workflow' }>;

function strategyFor(record: ActiveRequirement): DeliveryStrategy {
  return record.strategy === 'merge-to-target' ? 'merge-main' : 'independent';
}

function acceptedDelivery(state: WorkflowState, nodeId: string) {
  const delivery = selectedWorkflowDelivery(state, nodeId);
  if (
    delivery?.check === 'pass' &&
    !state.reviews.some((review) => review.nodeId === nodeId) &&
    state.decisions.some(
      (decision) =>
        decision.deliveryId === delivery.id &&
        decision.kind === 'accepted' &&
        (delivery.candidate
          ? !!decision.candidate && sameRef(delivery.candidate, decision.candidate)
          : decision.candidate === undefined)
    )
  )
    return delivery;
}

function valueFor(state: WorkflowState, ref: Ref): Json {
  const artifact = state.artifacts.find((item) => sameRef(item.ref, ref));
  if (!artifact) throw new PluginError('SCOPE_DENIED', '工作流制品版本不存在。');
  return artifact.value;
}

function candidateFor(state: WorkflowState, delivery: WorkflowDelivery) {
  if (delivery.candidate?.kind !== 'candidate.set' || delivery.candidate.schemaVersion !== 1)
    throw new PluginError('SCOPE_DENIED', '签收记录未绑定提交清单。');
  return candidateSetSchema.parse(valueFor(state, delivery.candidate)).candidates;
}

function latestBranchCandidates(state: WorkflowState): Map<string, CandidateCommit> {
  const latest = new Map<string, CandidateCommit>();
  for (const node of state.template.nodes) {
    // The simple workflow has no milestone node. Its tested and accepted set
    // is the first eligible candidate for the integration branches.
    if (
      node.type !==
      (state.template.workflow === 'simple' ? 'ply.manual-acceptance' : 'ply.milestone-gate')
    )
      continue;
    const delivery = acceptedDelivery(state, node.id);
    if (!delivery) continue;
    for (const candidate of candidateFor(state, delivery))
      latest.set(candidate.repositoryId, candidate);
  }
  return latest;
}

function candidateMatches(a: readonly CandidateCommit[], b: readonly CandidateCommit[]): boolean {
  if (a.length !== b.length) return false;
  const map = new Map(a.map((item) => [item.repositoryId, item.commit]));
  return (
    map.size === a.length &&
    new Set(b.map((item) => item.repositoryId)).size === b.length &&
    b.every((item) => map.get(item.repositoryId) === item.commit)
  );
}

export function createWorkbenchDeliveryService(db: AppDb, loadProject: LoadWorkbenchProject) {
  const repo = createWorkbenchRepository<WorkflowState>(db);
  const lanes = new KeyedMutex();
  function requireWorkflow(id: string): ActiveRequirement {
    const record = repo.get(id);
    if (record?.kind !== 'workflow') throw new PluginError('SCOPE_DENIED', '工作流需求不存在。');
    return record;
  }

  async function resolveProject(binding: WorkbenchProject) {
    const project = await loadProject(binding.projectId);
    if (
      !project ||
      project.id !== binding.projectId ||
      project.type !== 'local' ||
      project.repositoryWorkspaceId !== binding.repositoryId
    )
      throw new PluginError('SCOPE_DENIED', '本地项目与锁定的参与仓库不一致。');
    return { ...binding, repositoryPath: await canonicalRepositoryRoot(project.path) };
  }

  /** Safe to replay after restart or an interrupted cross-repository ref update. */
  async function reconcileMilestones(requirementId: string): Promise<void> {
    return lanes.runExclusive(requirementId, async () => {
      const record = requireWorkflow(requirementId);
      const { state } = record;
      const latest = latestBranchCandidates(state);
      if (!latest.size) return;

      // A newly signed revision may replace an older signed sibling commit. Only that
      // exact, previously signed head can be replaced, and its immutable ref is kept.
      const acceptedDecisions = new Map(
        state.decisions
          .filter((item) => item.kind === 'accepted')
          .map((item) => [item.deliveryId, item])
      );
      const previous = new Map<string, Set<string>>();
      for (const delivery of state.deliveries) {
        const accepted = acceptedDecisions.get(delivery.id);
        if (
          delivery.check !== 'pass' ||
          delivery.candidate?.kind !== 'candidate.set' ||
          !accepted?.candidate ||
          !sameRef(accepted.candidate, delivery.candidate)
        )
          continue;
        for (const candidate of candidateFor(state, delivery)) {
          const commits = previous.get(candidate.repositoryId) ?? new Set<string>();
          commits.add(candidate.commit);
          previous.set(candidate.repositoryId, commits);
        }
      }
      if (
        latest.size > record.projects.length ||
        [...latest.keys()].some(
          (id) => !record.projects.some((binding) => binding.repositoryId === id)
        )
      )
        throw new PluginError('SCOPE_DENIED', '签收的候选包含非参与仓库。');

      for (const binding of record.projects) {
        const candidate = latest.get(binding.repositoryId);
        if (!candidate) continue;
        const project = await resolveProject(binding);
        const git = deliveryGit(project.repositoryPath);
        if (!(await hasAncestor(git, binding.baselineCommit, candidate.commit)))
          throw new PluginError('SCOPE_DENIED', '已签收提交不包含需求锁定的仓库基线。');
        const current = await refCommit(git, await localBranchRef(git, binding.integrationBranch));
        const accepted = current !== undefined && previous.get(binding.repositoryId)?.has(current);
        const expectedPrevious = accepted ? current : binding.baselineCommit;
        // Fail instead of applying stale state if another operation superseded the decision.
        if (
          latestBranchCandidates(requireWorkflow(requirementId).state).get(binding.repositoryId)
            ?.commit !== candidate.commit
        )
          throw new PluginError('STALE_ATTEMPT', '签收状态已经更新，请重新核对集成分支。');
        await advanceIntegrationBranch({
          requirementId,
          repositoryPath: project.repositoryPath,
          integrationBranch: binding.integrationBranch,
          expectedPrevious,
          commit: candidate.commit,
          ...(accepted && { replaceAccepted: true }),
        });
      }
    });
  }

  async function inspect({ context, request }: HostRequest): Promise<Json> {
    const params = deliveryInspectRequestSchema.parse(request);
    const record = requireWorkflow(context.requirementId);
    const { state } = record;
    const archive = state.template.nodes.find((node) => node.id === context.nodeId);
    const activeAttempt = state.attempts.find((attempt) => attempt.id === context.attemptId);
    if (
      archive?.type !== 'ply.archive' ||
      state.active[context.nodeId] !== context.attemptId ||
      (activeAttempt?.status !== 'running' && activeAttempt?.status !== 'waiting') ||
      params.strategy !== strategyFor(record)
    )
      throw new PluginError('SCOPE_DENIED', '当前批次无权核对需求归档。');
    const gate = archive.deps.find(
      (dep) =>
        dep.gate === 'accepted' &&
        state.template.nodes.some(
          (node) => node.id === dep.nodeId && node.type === 'ply.manual-acceptance'
        )
    );
    const accepted = gate && acceptedDelivery(state, gate.nodeId);
    const signedCandidate = accepted?.candidate;
    if (
      !signedCandidate ||
      !Object.values(activeAttempt.inputs)
        .flat()
        .some((ref) => sameRef(ref, signedCandidate)) ||
      !candidateMatches(params.candidates, candidateFor(state, accepted))
    )
      throw new PluginError('SCOPE_DENIED', '归档清单与当前负责人签收的验收版本不一致。');

    // Reconcile any durable milestone decision left between DB commit and ref update.
    await reconcileMilestones(record.id);
    const repositories = await Promise.all(record.projects.map(resolveProject));
    return deliveryInspectResultSchema.parse(
      await inspectDelivery({
        requirementId: record.id,
        strategy: params.strategy,
        repositories,
        candidates: params.candidates,
      })
    );
  }

  /** Export historical data from the selected immutable archive rather than reading a live branch. */
  function exportArchive(requirementId: string, rollback?: WorkbenchRollbackActivity): string {
    const record = requireWorkflow(requirementId);
    const { state } = record;
    const archive = currentWorkflowArchive(state);
    if (!archive) throw new Error('此需求未完成有效归档。');
    const { delivery, archiveRef } = archive;
    const { repositories, signedCandidate, actualCandidate, markdown } = archiveSchema.parse(
      valueFor(state, archiveRef)
    );
    const archivedAt = new Date(delivery.createdAt).getTime();
    const before = (at: string) => new Date(at).getTime() <= archivedAt;
    const archivedAttemptIds = new Set(
      state.attempts.filter((attempt) => before(attempt.startedAt)).map((attempt) => attempt.id)
    );
    const history: ArchiveHistoryEntry[] = [
      ...state.artifacts
        .filter((item) => !item.attemptId || archivedAttemptIds.has(item.attemptId))
        .filter((item) => item.ref.kind !== 'workbench.checkpoint')
        .map((item): ArchiveHistoryEntry => ({
          kind:
            item.ref.kind === 'test.report' || item.ref.kind === 'delivery.report'
              ? 'verification'
              : 'document',
          id: item.ref.id,
          data: { ref: item.ref, value: item.value },
        })),
      ...state.decisions
        .filter((decision) => before(decision.createdAt))
        .map((decision): ArchiveHistoryEntry => ({
          kind: 'decision',
          id: decision.deliveryId,
          data: decision,
        })),
      ...state.revisions
        .filter((revision) => before(revision.createdAt))
        .map((revision): ArchiveHistoryEntry => ({
          kind: revision.kind === 'rollback' ? 'rollback' : 'revision',
          id: revision.nodeId,
          data: revision,
        })),
      ...(rollback?.cleanup ?? []).map((item): ArchiveHistoryEntry => ({
        kind: 'rollback',
        id: item.attemptId,
        data: item,
      })),
      ...(rollback?.reverts ?? [])
        .filter((item) => before(item.recordedAt))
        .map((item): ArchiveHistoryEntry => ({
          kind: 'rollback',
          id: item.revertCommit,
          data: item,
        })),
      {
        kind: 'verification',
        id: delivery.report.id,
        data: { archive: archiveRef, signedCandidate, actualCandidate, markdown },
      },
    ];
    return renderArchiveReport({
      requirementId,
      title: record.title,
      strategy: strategyFor(record),
      archivedAt,
      inspection: { kind: 'delivery', repositories },
      ...(sameRef(actualCandidate, signedCandidate)
        ? {}
        : {
            revalidation: {
              reportId: delivery.report.id,
              status: 'pass',
              candidates: candidateSetSchema.parse(valueFor(state, actualCandidate)).candidates,
            },
          }),
      history,
    });
  }

  return { inspect, reconcileMilestones, exportArchive };
}
