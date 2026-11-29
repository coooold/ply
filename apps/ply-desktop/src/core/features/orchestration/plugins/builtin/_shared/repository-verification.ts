import { z } from 'zod';
import { VERIFICATION_RUN } from '../../../api/plugins/capabilities';
import {
  allPass,
  assertEvent,
  binding,
  deliver,
  fail,
  parseVerification,
  publish,
  scenariosFor,
  waitJob,
} from '../../../api/plugins/handler-support';
import {
  type AttemptContext,
  type GrantedHost,
  type Ref,
  type ResumeEvent,
  PluginError,
  idSchema,
  refSchema,
} from '../../../api/plugins/protocol';
import { type Commit, type TestScenario, testScenarioSchema } from '../../../api/plugins/schemas';

const initialSchema = z.object({ stage: z.literal('start'), jobId: idSchema });
const formSchema = z.object({ stage: z.literal('commit'), taskId: idSchema, formId: idSchema });
const conflictSchema = z.object({
  stage: z.literal('resolve-conflict'),
  integrationId: idSchema,
  formId: idSchema,
});
const verificationSchema = z.object({
  stage: z.literal('verify'),
  candidate: refSchema,
  scenarios: z.array(testScenarioSchema),
  jobId: idSchema,
  taskId: idSchema.optional(),
});
export const checkpointSchema = z.discriminatedUnion('stage', [
  initialSchema,
  formSchema,
  conflictSchema,
  verificationSchema,
]);

export const repository = (ctx: AttemptContext): string => {
  if (!ctx.repositoryId || !ctx.repositoryIds.includes(ctx.repositoryId)) {
    throw new PluginError('SCOPE_DENIED', '执行节点没有受权仓库');
  }
  return ctx.repositoryId;
};

export async function startRepositoryVerification(
  ctx: AttemptContext,
  host: GrantedHost,
  commit: Commit,
  taskId?: string,
  sources?: Commit[]
) {
  if (commit.repositoryId !== repository(ctx)) {
    throw new PluginError('SCOPE_DENIED', '当前提交不属于执行仓库');
  }
  const scenarios = await scenariosFor(ctx, host, 'repository', [commit.repositoryId]);
  if (scenarios.length === 0) {
    return deliver(ctx, host, '缺少单仓自动验证场景，不能形成可签收交付', {
      check: 'needs-work',
      ...(taskId && !sources ? { taskId } : {}),
    });
  }
  const candidate = await publish(host, 'candidate', 'repo.commit', commit);
  return waitJob(
    host,
    'verify',
    VERIFICATION_RUN,
    '等待单仓验证',
    {
      candidates: [commit],
      scenarios,
      scope: 'repository',
      ...(taskId ? { taskId } : {}),
      ...(sources ? { sources } : {}),
    },
    { stage: 'verify', candidate, scenarios, ...(taskId && !sources ? { taskId } : {}) }
  );
}

export async function finishVerification(
  ctx: AttemptContext,
  host: GrantedHost,
  saved: { jobId: string; candidate: Ref; scenarios: TestScenario[]; taskId?: string },
  event: ResumeEvent,
  outputName: 'commit' | 'bundle',
  title: string
) {
  assertEvent(event, 'job', saved.jobId);
  const result = parseVerification(event, saved.scenarios);
  if (result.kind === 'runner-error') return fail(result);
  const passed = allPass(result.results);
  const verification = await publish(host, 'verification', 'test.report', {
    candidate: saved.candidate,
    scenarios: binding(ctx, 'scenarios'),
    results: result.results,
  });
  return deliver(ctx, host, passed ? title + '通过' : title + '未通过', {
    check: passed ? 'pass' : 'needs-work',
    // A failed combination remains inspectable; a failed repository integration
    // or task does not advertise a usable commit on its output port.
    outputs: {
      ...(passed || outputName === 'bundle' ? { [outputName]: [saved.candidate] } : {}),
      verification: [verification],
    },
    verification: result.results,
    questions: result.results
      .filter(({ status }) => status !== 'pass')
      .map(({ scenarioId, detail }) => {
        const related = saved.scenarios.find(({ id }) => id === scenarioId)?.taskIds ?? [];
        return `${scenarioId}：${detail}${related.length ? '；相关任务：' + related.join('、') : ''}`;
      }),
    candidate: saved.candidate,
    ...(saved.taskId ? { taskId: saved.taskId } : {}),
  });
}
