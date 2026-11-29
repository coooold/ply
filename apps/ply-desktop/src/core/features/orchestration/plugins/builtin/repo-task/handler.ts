import { REPO_TASK } from '../../../api/plugins/capabilities';
import {
  assertEvent,
  candidateBaseline,
  fail,
  read,
  waitForm,
  waitJob,
} from '../../../api/plugins/handler-support';
import { type NodeHandler, PluginError } from '../../../api/plugins/protocol';
import {
  repoTaskResultSchema,
  taskCommitFormSchema,
  taskConfigSchema,
} from '../../../api/plugins/schemas';
import {
  checkpointSchema,
  finishVerification,
  repository,
  startRepositoryVerification,
} from '../_shared/repository-verification';
export const repoTaskHandler: NodeHandler = {
  mode: 'resumable',
  validate: () => [],
  async run(ctx, host) {
    const config = taskConfigSchema.parse(ctx.config);
    const baselineCommit = config.baselineCommit ?? (await candidateBaseline(ctx, host));
    return waitJob(
      host,
      'provision',
      REPO_TASK,
      '等待分配独立工作树并启动开发会话',
      {
        ...config,
        repositoryId: repository(ctx),
        inputs: ctx.inputs,
        ...(baselineCommit ? { baselineCommit } : {}),
      },
      { stage: 'start' }
    );
  },
  async resume(ctx, checkpoint, event, host) {
    const saved = await read(host, checkpoint, checkpointSchema);
    if (saved.stage === 'start') {
      assertEvent(event, 'job', saved.jobId);
      const result = repoTaskResultSchema.parse(event.value);
      if (result.kind === 'runner-error') return fail(result);
      return waitForm(
        host,
        'submission',
        'form.repo-task',
        '会话结束不是交付。提交工作树的固定提交后开始验证',
        {
          stage: 'commit',
          taskId: result.taskId,
          ...(result.conversationId ? { conversationId: result.conversationId } : {}),
          ...(result.workspaceId ? { workspaceId: result.workspaceId } : {}),
        },
        'commit'
      );
    }
    if (saved.stage === 'commit') {
      assertEvent(event, 'form', saved.formId);
      const { commit } = taskCommitFormSchema.parse(event.value);
      return startRepositoryVerification(
        ctx,
        host,
        { repositoryId: repository(ctx), commit },
        saved.taskId
      );
    }
    if (saved.stage !== 'verify') throw new PluginError('STALE_ATTEMPT', '任务和等待项不匹配');
    return finishVerification(ctx, host, saved, event, 'commit', '单仓任务验证');
  },
};
