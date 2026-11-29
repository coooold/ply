import { z } from 'zod';
import { DELIVERY_INSPECT, VERIFICATION_RUN } from '../../../api/plugins/capabilities';
import {
  allPass,
  assertEvent,
  binding,
  deliver,
  exactRepositories,
  fail,
  parseVerification,
  publish,
  read,
  reconcileResults,
  waitForm,
  waitJob,
} from '../../../api/plugins/handler-support';
import {
  type AttemptContext,
  type GrantedHost,
  type NodeHandler,
  type Ref,
  PluginError,
  idSchema,
  refSchema,
  sameRef,
} from '../../../api/plugins/protocol';
import {
  type Commit,
  type ScenarioResult,
  type TestScenario,
  acceptanceFormSchema,
  acceptanceSchema,
  archiveConfigSchema,
  candidateSetSchema,
  deliveryInspectResultSchema,
  deliveryInspectionSchema,
  resultSchema,
  testPlanSchema,
  verificationRequestSchema,
} from '../../../api/plugins/schemas';

type Inspection = z.infer<typeof deliveryInspectionSchema>['repositories'];
type Batch = z.infer<typeof verificationRequestSchema>;

const initialCheckpoint = z.object({ stage: z.literal('inspect'), jobId: idSchema });
const changedCheckpoint = z.object({
  stage: z.enum(['automatic', 'manual', 'confirm']),
  actual: refSchema,
  findings: deliveryInspectionSchema.shape.repositories,
  batches: z.array(verificationRequestSchema),
  pending: z.number().int().nonnegative(),
  results: z.array(resultSchema),
  jobId: idSchema.optional(),
  formId: idSchema.optional(),
});
const checkpointSchema = z.union([initialCheckpoint, changedCheckpoint]);
type Reverification = Omit<z.infer<typeof changedCheckpoint>, 'stage' | 'jobId' | 'formId'>;

function observedCandidates(
  signed: Commit[],
  findings: Inspection,
  strategy: 'independent' | 'merge-main'
): Commit[] | null {
  if (
    findings.length !== signed.length ||
    new Set(findings.map(({ repositoryId }) => repositoryId)).size !== signed.length
  ) {
    throw new PluginError('INVALID_RESULT', '交付核对必须逐仓返回结果');
  }
  const observed: Commit[] = [];
  for (const { repositoryId, commit } of signed) {
    const record = findings.find((row) => row.repositoryId === repositoryId);
    if (!record || record.signedCommit !== commit) {
      throw new PluginError('INVALID_RESULT', '核对结果与签收清单不一致：' + repositoryId);
    }
    if (
      strategy === 'independent' &&
      record.status === 'retained' &&
      record.actualCommit === commit
    ) {
      observed.push({ repositoryId, commit });
    }
    if (strategy === 'merge-main' && record.status === 'merged' && record.actualCommit) {
      observed.push({ repositoryId, commit: record.actualCommit });
    }
  }
  return observed.length === signed.length ? observed : null;
}

function findingsText(findings: Inspection): string[] {
  const labels = {
    retained: '签收版本已保留',
    merged: '已核对合入',
    pending: '待核对',
    missing: '缺少交付证明',
  } as const;
  return findings.map(
    (row) =>
      `${row.repositoryId}：${labels[row.status]}；签收 ${row.signedCommit}${
        row.actualCommit ? '；实际 ' + row.actualCommit : ''
      }${row.message ? '；' + row.message : ''}`
  );
}

async function archived(
  ctx: AttemptContext,
  host: GrantedHost,
  signed: Ref,
  actual: Ref,
  findings: Inspection,
  verification: ScenarioResult[]
) {
  const { strategy } = archiveConfigSchema.parse(ctx.config);
  const rendered = findingsText(findings);
  const markdown = [
    '# 交付归档',
    '',
    `策略：${strategy === 'independent' ? '独立分支' : '合入主干'}`,
    '',
    ...rendered.map((line) => '- ' + line),
    ...(verification.length
      ? [
          '',
          '## 实际组合复验',
          ...verification.map((item) => `- ${item.scenarioId}: ${item.status} — ${item.detail}`),
        ]
      : []),
  ].join('\n');
  const archive = await publish(host, 'archive', 'delivery.archive', {
    strategy,
    signedCandidate: signed,
    actualCandidate: actual,
    repositories: findings,
    markdown,
  });
  return deliver(ctx, host, '已核对全部仓库，形成归档清单', {
    candidate: actual,
    outputs: { archive: [archive], bundle: [actual] },
    verification,
    questions: rendered,
  });
}

function changedScenarios(scenarios: TestScenario[], signed: Commit[], actual: Commit[]) {
  const changed = signed
    .filter(
      (item) =>
        actual.find((other) => other.repositoryId === item.repositoryId)?.commit !== item.commit
    )
    .map((item) => item.repositoryId);
  const affected = scenarios.filter((scenario) =>
    scenario.repositoryIds.some((id) => changed.includes(id))
  );
  return { changed, affected };
}

function automaticBatches(affected: TestScenario[], actual: Commit[]): Batch[] {
  const automatic = affected.filter((scenario) => scenario.method === 'automatic');
  const batches: Batch[] = actual.flatMap((commit) => {
    const scopes = automatic.filter(
      (scenario) =>
        scenario.scope === 'repository' && scenario.repositoryIds.includes(commit.repositoryId)
    );
    return scopes.length
      ? [{ candidates: [commit], scenarios: scopes, scope: 'repository' as const }]
      : [];
  });
  const bundle = automatic.filter((scenario) => scenario.scope === 'bundle');
  if (bundle.length > 0) batches.push({ candidates: actual, scenarios: bundle, scope: 'bundle' });
  return batches;
}

async function confirm(ctx: AttemptContext, host: GrantedHost, state: Reverification) {
  const strategy = archiveConfigSchema.parse(ctx.config).strategy;
  const { candidates } = await read(host, binding(ctx, 'bundle'), candidateSetSchema);
  return waitJob(
    host,
    'confirm-delivery',
    DELIVERY_INSPECT,
    '等待再次核对实际合入版本',
    { strategy, candidates },
    { ...state, stage: 'confirm' }
  );
}

async function nextVerification(ctx: AttemptContext, host: GrantedHost, state: Reverification) {
  const batch = state.batches[state.pending];
  if (batch) {
    return waitJob(
      host,
      'reverify-' + state.pending,
      VERIFICATION_RUN,
      '等待核对实际合入组合的自动场景',
      batch,
      { ...state, stage: 'automatic' }
    );
  }
  const signed = await read(host, binding(ctx, 'bundle'), candidateSetSchema);
  const actual = await read(host, state.actual, candidateSetSchema);
  const { scenarios } = await read(host, binding(ctx, 'scenarios'), testPlanSchema);
  const { affected } = changedScenarios(scenarios, signed.candidates, actual.candidates);
  if (affected.some((scenario) => scenario.method === 'manual')) {
    return waitForm(
      host,
      'reverify-actual',
      'manual.acceptance.form',
      '实际合入组合有变化，请填写受影响场景的人工复验',
      { ...state, stage: 'manual' },
      'archive.reverify'
    );
  }
  return confirm(ctx, host, state);
}

export const archiveHandler: NodeHandler = {
  mode: 'resumable',
  validate: () => [],
  async run(ctx, host) {
    const signed = binding(ctx, 'bundle');
    const plan = binding(ctx, 'scenarios');
    const acceptance = await read(host, binding(ctx, 'acceptance'), acceptanceSchema);
    if (
      !sameRef(acceptance.candidate, signed) ||
      !sameRef(acceptance.scenarios, plan) ||
      !allPass(acceptance.results)
    ) {
      throw new PluginError('INVALID_BINDING', '归档候选必须匹配已通过验收的版本与测试计划');
    }
    const { candidates } = await read(host, signed, candidateSetSchema);
    exactRepositories(candidates, ctx.repositoryIds);
    const { strategy } = archiveConfigSchema.parse(ctx.config);
    return waitJob(
      host,
      'inspect-delivery',
      DELIVERY_INSPECT,
      '等待逐仓核对签收版本和交付分支',
      { strategy, candidates },
      { stage: 'inspect' }
    );
  },
  async resume(ctx, checkpoint, event, host) {
    const saved = await read(host, checkpoint, checkpointSchema);
    const signed = binding(ctx, 'bundle');
    const { candidates } = await read(host, signed, candidateSetSchema);
    const { strategy } = archiveConfigSchema.parse(ctx.config);
    if (saved.stage === 'inspect' || saved.stage === 'confirm') {
      assertEvent(event, 'job', idSchema.parse(saved.jobId));
      const result = deliveryInspectResultSchema.parse(event.value);
      if (result.kind === 'runner-error') return fail(result);
      const observed = observedCandidates(candidates, result.repositories, strategy);
      if (!observed) {
        const partial = result.repositories.some((item) => item.status === 'merged');
        return deliver(ctx, host, partial ? '部分已合入，不能归档' : '交付尚未全部核对，不能归档', {
          check: 'needs-work',
          candidate: signed,
          questions: findingsText(result.repositories),
        });
      }
      if (saved.stage === 'confirm') {
        const tested = await read(host, saved.actual, candidateSetSchema);
        if (
          observed.some(
            (item) =>
              !tested.candidates.some(
                (other) => other.repositoryId === item.repositoryId && other.commit === item.commit
              )
          )
        ) {
          return deliver(ctx, host, '复验期间实际合入版本发生变化，请重新核对', {
            check: 'needs-work',
            candidate: saved.actual,
            questions: findingsText(result.repositories),
          });
        }
        return archived(ctx, host, signed, saved.actual, result.repositories, saved.results);
      }
      const { scenarios } = await read(host, binding(ctx, 'scenarios'), testPlanSchema);
      const { changed, affected } = changedScenarios(scenarios, candidates, observed);
      if (!changed.length) return archived(ctx, host, signed, signed, result.repositories, []);
      const actual = await publish(host, 'actual', 'candidate.set', { candidates: observed });
      if (changed.some((id) => !affected.some((scenario) => scenario.repositoryIds.includes(id)))) {
        return deliver(ctx, host, '实际合入仓库存在未覆盖的变化，不能归档', {
          check: 'needs-work',
          candidate: actual,
          questions: findingsText(result.repositories),
        });
      }
      return nextVerification(ctx, host, {
        actual,
        findings: result.repositories,
        batches: automaticBatches(affected, observed),
        pending: 0,
        results: [],
      });
    }
    if (saved.stage === 'automatic') {
      assertEvent(event, 'job', idSchema.parse(saved.jobId));
      const batch = saved.batches[saved.pending];
      if (!batch) throw new PluginError('STALE_ATTEMPT', '复验批次已结束');
      const result = parseVerification(event, batch.scenarios);
      if (result.kind === 'runner-error') return fail(result);
      const results = [...saved.results, ...result.results];
      if (!allPass(result.results)) {
        return deliver(ctx, host, '实际合入版本的自动复验未通过，不能归档', {
          check: 'needs-work',
          candidate: saved.actual,
          verification: results,
          questions: findingsText(saved.findings),
        });
      }
      return nextVerification(ctx, host, {
        actual: saved.actual,
        findings: saved.findings,
        batches: saved.batches,
        pending: saved.pending + 1,
        results,
      });
    }
    assertEvent(event, 'form', idSchema.parse(saved.formId));
    const { scenarios } = await read(host, binding(ctx, 'scenarios'), testPlanSchema);
    const { candidates: actual } = await read(host, saved.actual, candidateSetSchema);
    const { affected } = changedScenarios(scenarios, candidates, actual);
    const submitted = acceptanceFormSchema.parse(event.value);
    const verification = reconcileResults(
      affected.filter((scenario) => scenario.method === 'manual'),
      submitted.results
    );
    const results = [...saved.results, ...verification];
    if (!allPass(verification)) {
      return deliver(ctx, host, '实际合入版本的人工复验未通过，不能归档', {
        check: 'needs-work',
        candidate: saved.actual,
        verification: results,
        questions: findingsText(saved.findings),
      });
    }
    return confirm(ctx, host, {
      actual: saved.actual,
      findings: saved.findings,
      batches: saved.batches,
      pending: saved.pending,
      results,
    });
  },
};
