import { REPO_INTEGRATE } from '../../../api/plugins/capabilities';
import {
  assertEvent,
  candidateBaseline,
  deliver,
  fail,
  read,
  readCandidates,
  waitForm,
  waitJob,
} from '../../../api/plugins/handler-support';
import { type NodeHandler, PluginError } from '../../../api/plugins/protocol';
import {
  commitSchema,
  integrateConfigSchema,
  repoIntegrateResultSchema,
  taskCommitFormSchema,
} from '../../../api/plugins/schemas';
import {
  checkpointSchema,
  finishVerification,
  repository,
  startRepositoryVerification,
} from '../_shared/repository-verification';
export const repoIntegrateHandler: NodeHandler = {
  mode: 'resumable',
  validate: (_, inputs) =>
    (inputs.candidates?.length ?? 0) >= 2 ? [] : [{ message: '同仓整合至少需要两个提交' }],
  async run(ctx, host) {
    const candidates = await readCandidates(ctx, host, 'candidates');
    const repositoryId = repository(ctx);
    if (candidates.some((candidate) => candidate.repositoryId !== repositoryId)) {
      throw new PluginError('SCOPE_DENIED', '禁止将其他仓库的提交传入单仓整合');
    }
    const config = integrateConfigSchema.parse(ctx.config);
    const baselineCommit = config.baselineCommit ?? (await candidateBaseline(ctx, host));
    return waitJob(
      host,
      'integrate',
      REPO_INTEGRATE,
      '等待在新的整合工作树汇聚固定提交',
      { candidates, repositoryId, ...(baselineCommit ? { baselineCommit } : {}) },
      { stage: 'start' }
    );
  },
  async resume(ctx, checkpoint, event, host) {
    const saved = await read(host, checkpoint, checkpointSchema);
    if (saved.stage === 'commit') {
      throw new PluginError('STALE_ATTEMPT', '整合节点不能接受其他任务提交');
    }
    if (saved.stage === 'resolve-conflict') {
      assertEvent(event, 'form', saved.formId);
      const { commit } = taskCommitFormSchema.parse(event.value);
      const sources = await readCandidates(ctx, host, 'candidates');
      return startRepositoryVerification(
        ctx,
        host,
        { repositoryId: repository(ctx), commit },
        saved.integrationId,
        sources
      );
    }
    if (saved.stage === 'start') {
      assertEvent(event, 'job', saved.jobId);
      const result = repoIntegrateResultSchema.parse(event.value);
      if (result.kind === 'runner-error') return fail(result);
      if (result.kind === 'conflict') {
        if (result.taskId) {
          return waitForm(
            host,
            'resolve',
            'form.repo-task',
            '在保留的整合工作树中解决冲突，合入所有原候选后提交 SHA：' +
              result.message +
              (result.workspacePath ? '；整合路径：' + result.workspacePath : ''),
            { stage: 'resolve-conflict', integrationId: result.taskId },
            'commit'
          );
        }
        return deliver(ctx, host, '存在整合冲突，原任务提交未改动', {
          check: 'needs-work',
          questions: [
            result.message,
            ...(result.workspacePath ? ['整合路径：' + result.workspacePath] : []),
          ],
        });
      }
      const sources = await readCandidates(ctx, host, 'candidates');
      return startRepositoryVerification(
        ctx,
        host,
        commitSchema.parse(result.candidate),
        result.taskId,
        sources
      );
    }
    return finishVerification(ctx, host, saved, event, 'commit', '整合候选验证');
  },
};
