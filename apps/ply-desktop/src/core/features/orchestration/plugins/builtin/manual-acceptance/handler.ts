import { z } from 'zod';
import {
  allPass,
  assertEvent,
  assertScope,
  binding,
  deliver,
  exactRepositories,
  publish,
  read,
  readCandidates,
  reconcileResults,
  waitForm,
} from '../../../api/plugins/handler-support';
import {
  type AttemptContext,
  type GrantedHost,
  type NodeHandler,
  type Ref,
  type ResumeEvent,
  PluginError,
  idSchema,
  refSchema,
  sameRef,
} from '../../../api/plugins/protocol';
import {
  acceptanceFormSchema,
  candidateSetSchema,
  candidateReviewSchema,
  testPlanSchema,
} from '../../../api/plugins/schemas';
const acceptanceCheckpointSchema = z.object({
  formId: idSchema,
  candidate: refSchema,
  scenarios: refSchema,
});

async function waitForManualResults(ctx: AttemptContext, host: GrantedHost, candidate: Ref) {
  const scenarios = binding(ctx, 'scenarios');
  const plan = await read(host, scenarios, testPlanSchema);
  if (!plan.scenarios.some((scenario) => scenario.method === 'manual')) {
    return deliver(ctx, host, '测试计划未约定人工验收场景', { check: 'needs-work', candidate });
  }
  return waitForm(
    host,
    'acceptance-checkpoint',
    'manual.acceptance.form',
    '请填写固定组合的人工场景实测结果；填写不等于签收',
    { candidate, scenarios }
  );
}

async function recordManualResults(
  ctx: AttemptContext,
  host: GrantedHost,
  candidate: Ref,
  saved: z.infer<typeof acceptanceCheckpointSchema>,
  event: ResumeEvent
) {
  assertEvent(event, 'form', saved.formId);
  const scenarios = binding(ctx, 'scenarios');
  if (!sameRef(saved.candidate, candidate) || !sameRef(saved.scenarios, scenarios)) {
    throw new PluginError('STALE_ATTEMPT', '验收的候选或场景已变更');
  }
  const plan = await read(host, scenarios, testPlanSchema);
  const form = acceptanceFormSchema.parse(event.value);
  const results = reconcileResults(
    plan.scenarios.filter((scenario) => scenario.method === 'manual'),
    form.results
  );
  const passed = allPass(results);
  const acceptance = await publish(host, 'acceptance', 'manual.acceptance', {
    candidate,
    scenarios,
    results,
  });
  return deliver(ctx, host, passed ? '人工实测通过，等待签收' : '人工实测缺项或未通过', {
    check: passed ? 'pass' : 'needs-work',
    outputs: { bundle: [candidate], acceptance: [acceptance] },
    verification: results,
    candidate,
  });
}

export const manualAcceptanceHandler: NodeHandler = {
  mode: 'resumable',
  validate: () => [],
  async run(ctx, host) {
    const candidate = binding(ctx, 'bundle');
    const review = await read(host, binding(ctx, 'review'), candidateReviewSchema);
    if (
      !sameRef(review.candidate, candidate) ||
      review.findings.some((item) => item.severity === 'blocker')
    ) {
      throw new PluginError('INVALID_BINDING', '人工验收只能使用已通过审查的同一组合');
    }
    return waitForManualResults(ctx, host, candidate);
  },
  async resume(ctx, checkpoint, event, host) {
    const saved = await read(host, checkpoint, acceptanceCheckpointSchema);
    return recordManualResults(ctx, host, binding(ctx, 'bundle'), saved, event);
  },
};

export const simpleManualAcceptanceHandler: NodeHandler = {
  mode: 'resumable',
  validate: () => [],
  async run(ctx, host) {
    const candidates = await readCandidates(ctx, host, 'candidates');
    exactRepositories(candidates, ctx.repositoryIds);
    const plan = await read(host, binding(ctx, 'scenarios'), testPlanSchema);
    const covered = plan.scenarios.flatMap(({ repositoryIds }) => repositoryIds);
    assertScope(ctx, covered);
    if (
      plan.scenarios.some(({ method }) => method !== 'manual') ||
      ctx.repositoryIds.some((id) => !covered.includes(id))
    ) {
      throw new PluginError('INVALID_BINDING', '简化测试须包含覆盖全部参与仓库的人工场景');
    }
    const candidate = await publish(host, 'bundle', 'candidate.set', { candidates });
    return waitForManualResults(ctx, host, candidate);
  },
  async resume(ctx, checkpoint, event, host) {
    const saved = await read(host, checkpoint, acceptanceCheckpointSchema);
    const { candidates } = await read(host, saved.candidate, candidateSetSchema);
    const current = await readCandidates(ctx, host, 'candidates');
    exactRepositories(current, ctx.repositoryIds);
    if (
      candidates.length !== current.length ||
      candidates.some(
        ({ repositoryId, commit }) =>
          !current.some((item) => item.repositoryId === repositoryId && item.commit === commit)
      )
    ) {
      throw new PluginError('STALE_ATTEMPT', '测试的固定开发提交已变更');
    }
    return recordManualResults(ctx, host, saved.candidate, saved, event);
  },
};
