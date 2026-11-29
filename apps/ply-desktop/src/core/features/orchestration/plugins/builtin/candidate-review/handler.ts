import { draftCheckpointSchema, finishDraft, startDraft } from '../../../api/plugins/authoring';
import {
  assertEvent,
  binding,
  deliver,
  exactRepositories,
  publish,
  read,
} from '../../../api/plugins/handler-support';
import {
  type NodeHandler,
  PluginError,
  idSchema,
  refSchema,
  sameRef,
} from '../../../api/plugins/protocol';
import {
  candidateReviewFormSchema,
  candidateSetSchema,
  developmentPlanSchema,
} from '../../../api/plugins/schemas';
const candidateCheckpointSchema = draftCheckpointSchema.extend({ candidate: refSchema });
const reviewKind = 'candidate.review.form';

export const candidateReviewHandler: NodeHandler = {
  mode: 'resumable',
  validate: () => [],
  async run(ctx, host) {
    const candidate = binding(ctx, 'bundle');
    const { candidates } = await read(host, candidate, candidateSetSchema);
    exactRepositories(candidates, ctx.repositoryIds);
    return startDraft(ctx, host, reviewKind, '需求级审查（阻塞项和责任任务）', { candidate });
  },
  async resume(ctx, checkpoint, event, host) {
    const saved = await read(host, checkpoint, candidateCheckpointSchema);
    const candidate = binding(ctx, 'bundle');
    if (!sameRef(candidate, saved.candidate))
      throw new PluginError('STALE_ATTEMPT', '候选已变更，需要重新审查');
    if (saved.jobId) {
      return finishDraft(
        host,
        event,
        saved.jobId,
        reviewKind,
        '需求级审查',
        candidateReviewFormSchema,
        { candidate }
      );
    }
    assertEvent(event, 'form', idSchema.parse(saved.formId));
    const form = candidateReviewFormSchema.parse(event.value);
    const plan = await read(host, binding(ctx, 'plan'), developmentPlanSchema);
    const tasks = new Set(
      plan.milestones.flatMap((milestone) => milestone.tasks.map((task) => task.id))
    );
    for (const finding of form.findings) {
      if (finding.taskIds.some((id) => !tasks.has(id))) {
        throw new PluginError('INVALID_DOCUMENT', '审查包含开发计划中不存在的责任任务');
      }
    }
    const findings = form.findings.filter(({ severity }) => severity === 'blocker');
    const review = await publish(host, 'review', 'candidate.review', { ...form, candidate });
    return deliver(ctx, host, form.summary, {
      check: findings.length > 0 ? 'needs-work' : 'pass',
      candidate,
      outputs: { bundle: [candidate], review: [review] },
      questions: form.findings.map(({ message, taskIds }) =>
        taskIds.length ? `${message}（任务：${taskIds.join('、')}）` : message
      ),
    });
  },
};
