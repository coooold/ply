import { z } from 'zod';
import {
  allPass,
  assertEvent,
  binding,
  deliver,
  publish,
  read,
  reconcileResults,
  waitForm,
} from '../../../api/plugins/handler-support';
import {
  type NodeHandler,
  PluginError,
  idSchema,
  refSchema,
  sameRef,
} from '../../../api/plugins/protocol';
import {
  acceptanceFormSchema,
  candidateReviewSchema,
  testPlanSchema,
} from '../../../api/plugins/schemas';
const acceptanceCheckpointSchema = z.object({
  formId: idSchema,
  candidate: refSchema,
  scenarios: refSchema,
});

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
  },
  async resume(ctx, checkpoint, event, host) {
    const saved = await read(host, checkpoint, acceptanceCheckpointSchema);
    assertEvent(event, 'form', idSchema.parse(saved.formId));
    const candidate = binding(ctx, 'bundle');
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
  },
};
