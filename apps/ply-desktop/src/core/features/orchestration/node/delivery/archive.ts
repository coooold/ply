import type { BoundExec } from '@ply/core/services/exec/api';
import {
  assertCommit,
  canonicalRepositoryRoot,
  deliveryGit,
  exactChangesReachTarget,
  fullCommit,
  hasAncestor,
  localBranchRef,
  rawTreeChanges,
  refCommit,
  retainCommit,
} from './git-retention';

export type DeliveryStrategy = 'independent' | 'merge-main';

export type DeliveryRepository = {
  repositoryId: string;
  repositoryPath: string;
  integrationBranch: string;
  targetBranch?: string;
  /** Optional recorded endpoint range for a squash/rebase on the chosen target branch. */
  rewrittenLanding?: { targetBefore: string; landedCommit: string };
};

export type CandidateCommit = { repositoryId: string; commit: string };
export type DeliveryInput = {
  requirementId: string;
  strategy: DeliveryStrategy;
  repositories: readonly DeliveryRepository[];
  /** The exact candidate already accepted by the owner, not a moving branch. */
  candidates: readonly CandidateCommit[];
};

export type RepositoryDelivery = {
  repositoryId: string;
  signedCommit: string;
  actualCommit?: string;
  status: 'retained' | 'merged' | 'pending' | 'missing';
  observedBranch?: string;
  pinRef?: string;
  message?: string;
};

export type DeliveryInspection = { kind: 'delivery'; repositories: RepositoryDelivery[] };

export async function inspectDelivery(input: DeliveryInput): Promise<DeliveryInspection> {
  const candidates = indexCandidates(input.candidates);
  if (
    !input.repositories.length ||
    new Set(input.repositories.map((repo) => repo.repositoryId)).size !==
      input.repositories.length ||
    candidates.size !== input.repositories.length ||
    input.repositories.some((repo) => !candidates.has(repo.repositoryId))
  )
    throw new Error('签收候选必须覆盖且只覆盖需求的参与仓库，每仓一个提交。');

  const repositories = await Promise.all(
    input.repositories.map(async (repo) => {
      const signedCommit = candidates.get(repo.repositoryId);
      if (!signedCommit) throw new Error('参与仓库缺少已签收提交。');
      return inspectRepository(input, repo, signedCommit);
    })
  );
  return { kind: 'delivery', repositories };
}

function indexCandidates(candidates: readonly CandidateCommit[]): Map<string, string> {
  const commits = new Map<string, string>();
  for (const entry of candidates) {
    assertCommit(entry.commit);
    if (!entry.repositoryId || commits.has(entry.repositoryId))
      throw new Error('候选清单的仓库标识缺失或重复。');
    commits.set(entry.repositoryId, entry.commit);
  }
  return commits;
}

async function inspectRepository(
  input: DeliveryInput,
  repo: DeliveryRepository,
  signedCommit: string
): Promise<RepositoryDelivery> {
  const result = { repositoryId: repo.repositoryId, signedCommit };
  const independent = input.strategy === 'independent';
  const branch = independent ? repo.integrationBranch : repo.targetBranch;
  if (!branch) return { ...result, status: 'missing', message: '未配置目标分支。' };

  try {
    const git = deliveryGit(await canonicalRepositoryRoot(repo.repositoryPath));
    if ((await fullCommit(git, signedCommit)) !== signedCommit)
      return { ...result, status: 'missing', message: '找不到已签收的原始提交。' };
    const ref = await localBranchRef(git, branch);
    const observed = await refCommit(git, ref);
    if (!observed)
      return { ...result, status: 'missing', observedBranch: branch, message: '本地分支不存在。' };

    const present =
      (await hasAncestor(git, signedCommit, observed)) ||
      (!independent &&
        ((await exactChangesReachTarget(git, signedCommit, observed)) ||
          (repo.rewrittenLanding !== undefined &&
            (await verifiesRewrittenLanding(git, signedCommit, observed, repo.rewrittenLanding)))));
    if (!present)
      return {
        ...result,
        status: 'pending',
        observedBranch: branch,
        message: independent
          ? '需求分支尚未保留该签收版本。'
          : '目标分支尚未包含该签收版本，也没有可核验的重写合入记录。',
      };

    // In independent mode later development on that branch is never implicitly delivered.
    const actualCommit = independent ? signedCommit : observed;
    const retain = (commit: string) =>
      retainCommit({
        requirementId: input.requirementId,
        repositoryPath: repo.repositoryPath,
        commit,
      });
    if (actualCommit !== signedCommit) await retain(signedCommit);
    const pinRef = await retain(actualCommit);
    return {
      ...result,
      status: independent ? 'retained' : 'merged',
      observedBranch: branch,
      actualCommit,
      pinRef,
    };
  } catch (error) {
    return {
      ...result,
      status: 'missing',
      observedBranch: branch,
      message: error instanceof Error ? error.message : '仓库状态无法核对。',
    };
  }
}

async function verifiesRewrittenLanding(
  git: BoundExec,
  signed: string,
  observed: string,
  landing: NonNullable<DeliveryRepository['rewrittenLanding']>
): Promise<boolean> {
  const { targetBefore, landedCommit } = landing;
  assertCommit(targetBefore);
  assertCommit(landedCommit);
  if (
    targetBefore === landedCommit ||
    !(await hasAncestor(git, targetBefore, landedCommit)) ||
    !(await hasAncestor(git, landedCommit, observed))
  )
    return false;

  // Compare complete per-path mode/blob changes from the unique fork point.
  // Do not invoke a merge here: repositories may configure executable merge drivers.
  // If main changed the same paths before landing, this deliberately does not infer equivalence.
  const forkPoints = (await git.exec(['merge-base', '--all', targetBefore, signed])).stdout.trim();
  if (forkPoints.includes('\n')) return false;
  assertCommit(forkPoints);
  const expected = await rawTreeChanges(git, forkPoints, signed);
  return (
    expected.length > 0 && expected.equals(await rawTreeChanges(git, targetBefore, landedCommit))
  );
}

export type ArchiveEvidence = {
  /** An immutable passing report for the entire actual candidate and all affected scenarios. */
  reportId: string;
  status: 'pass' | 'needs-work';
  candidates: readonly CandidateCommit[];
};

export type ArchiveStatus =
  | { status: 'ready'; candidates: CandidateCommit[]; retestReportId?: string }
  | { status: 'pending' | 'partial' }
  | { status: 'retest-required'; candidates: CandidateCommit[]; changedRepositories: string[] };

export function archiveStatus(
  inspection: DeliveryInspection,
  revalidation?: ArchiveEvidence
): ArchiveStatus {
  const repositories = inspection.repositories;
  const verified = repositories.filter(
    (repo) => (repo.status === 'retained' || repo.status === 'merged') && repo.actualCommit
  );
  if (!verified.length || verified.length !== repositories.length)
    return verified.some((repo) => repo.status === 'merged')
      ? { status: 'partial' }
      : { status: 'pending' };

  const actual = repositories.flatMap((repo) =>
    repo.actualCommit ? [{ repositoryId: repo.repositoryId, commit: repo.actualCommit }] : []
  );
  const changedRepositories = repositories
    .filter((repo) => repo.actualCommit !== repo.signedCommit)
    .map((repo) => repo.repositoryId);
  if (!changedRepositories.length) return { status: 'ready', candidates: actual };
  const tested = revalidation && indexCandidates(revalidation.candidates);
  const matching =
    tested?.size === actual.length &&
    actual.every((candidate) => tested.get(candidate.repositoryId) === candidate.commit);
  if (matching && revalidation?.status === 'pass' && revalidation.reportId)
    return { status: 'ready', candidates: actual, retestReportId: revalidation.reportId };
  return { status: 'retest-required', candidates: actual, changedRepositories };
}

export type ArchiveHistoryEntry = {
  kind: 'document' | 'verification' | 'decision' | 'revision' | 'rollback' | 'legacy';
  /** Value supplied from immutable workflow records; not just a link to live app state. */
  id: string;
  data: unknown;
};

export type ArchiveReportInput = {
  requirementId: string;
  title: string;
  strategy: DeliveryStrategy;
  archivedAt: number;
  inspection: DeliveryInspection;
  revalidation?: ArchiveEvidence;
  history: readonly ArchiveHistoryEntry[];
};

export function renderArchiveReport(input: ArchiveReportInput): string {
  const status = archiveStatus(input.inspection, input.revalidation);
  if (status.status !== 'ready') throw new Error('交付尚未核对或复验，不能归档。');
  const payload = JSON.stringify(
    {
      requirementId: input.requirementId,
      title: input.title,
      strategy: input.strategy,
      archivedAt: new Date(input.archivedAt).toISOString(),
      repositories: input.inspection.repositories,
      revalidation: status.retestReportId ? input.revalidation : undefined,
      history: input.history,
    },
    null,
    2
  );
  // Keep raw user/plugin text inside a fence that its contents cannot close.
  const longestFence = (payload.match(/`+/gu) ?? []).reduce(
    (length, run) => Math.max(length, run.length),
    2
  );
  const fence = '`'.repeat(longestFence + 1);
  const cell = (value: string) =>
    value.replace(/[\r\n]+/gu, ' ').replace(/[\\`*_[\]<>|]/gu, '\\$&');
  return [
    '# 需求交付归档',
    '',
    `交付策略：${input.strategy === 'independent' ? '独立分支' : '合入主干'}`,
    '',
    '| 仓库 | 签收提交 | 实际交付提交 |',
    '| --- | --- | --- |',
    ...input.inspection.repositories.map(
      (repo) =>
        `| ${cell(repo.repositoryId)} | \`${repo.signedCommit}\` | \`${repo.actualCommit ?? ''}\` |`
    ),
    '',
    '## 完整记录',
    '',
    `${fence}json`,
    payload,
    fence,
    '',
  ].join('\n');
}
