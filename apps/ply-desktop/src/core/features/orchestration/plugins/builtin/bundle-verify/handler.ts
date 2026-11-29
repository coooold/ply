import { z } from 'zod';
import { VERIFICATION_RUN } from '../../../api/plugins/capabilities';
import {
  binding,
  deliver,
  exactRepositories,
  publish,
  read,
  readCandidates,
  scenariosFor,
  waitJob,
} from '../../../api/plugins/handler-support';
import { type NodeHandler, idSchema, refSchema } from '../../../api/plugins/protocol';
import { candidateSetSchema, testScenarioSchema } from '../../../api/plugins/schemas';
import { finishVerification } from '../_shared/repository-verification';
const bundleCheckpointSchema = z.object({
  jobId: idSchema,
  candidate: refSchema,
  scenarios: z.array(testScenarioSchema),
  plan: refSchema,
});

export const bundleVerifyHandler: NodeHandler = {
  mode: 'resumable',
  validate: (_, inputs) =>
    (inputs.candidates?.length ?? 0) >= 2 ? [] : [{ message: '组合验证至少需要两个仓库提交' }],
  async run(ctx, host) {
    const candidates = await readCandidates(ctx, host, 'candidates');
    exactRepositories(candidates, ctx.repositoryIds);
    const plan = binding(ctx, 'scenarios');
    const scenarios = await scenariosFor(ctx, host, 'bundle', ctx.repositoryIds);
    const candidate = await publish(host, 'bundle', 'candidate.set', { candidates });
    if (scenarios.length === 0) {
      return deliver(ctx, host, '没有适用于本组合的跨仓自动验证场景', {
        check: 'needs-work',
        candidate,
        outputs: { bundle: [candidate] },
      });
    }
    return waitJob(
      host,
      'verify',
      VERIFICATION_RUN,
      '等待固定候选组合验证',
      { candidates, scenarios, scope: 'bundle' },
      { candidate, scenarios, plan }
    );
  },
  async resume(ctx, checkpoint, event, host) {
    const saved = await read(host, checkpoint, bundleCheckpointSchema);
    const { candidates } = await read(host, saved.candidate, candidateSetSchema);
    exactRepositories(candidates, ctx.repositoryIds);
    return finishVerification(ctx, host, saved, event, 'bundle', '跨仓组合验证');
  },
};
