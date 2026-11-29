import { z } from 'zod';
import { REPO_TASK, REPO_TASK_COMMIT } from '../../../api/plugins/capabilities';
import {
  assertEvent,
  candidateBaseline,
  deliver,
  fail,
  publish,
  read,
  waitForm,
  waitJob,
} from '../../../api/plugins/handler-support';
import {
  type AttemptContext,
  type GrantedHost,
  type NodeHandler,
  type ResumeEvent,
  PluginError,
  idSchema,
} from '../../../api/plugins/protocol';
import {
  repoTaskCommitRequestSchema,
  repoTaskCommitResultSchema,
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

async function runRepoTask(ctx: AttemptContext, host: GrantedHost) {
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
}

function waitForTaskCommit(host: GrantedHost, event: ResumeEvent, jobId: string, reason: string) {
  assertEvent(event, 'job', jobId);
  const result = repoTaskResultSchema.parse(event.value);
  if (result.kind === 'runner-error') return fail(result);
  return waitForm(
    host,
    'submission',
    'form.repo-task',
    reason,
    {
      stage: 'commit',
      taskId: result.taskId,
      ...(result.conversationId ? { conversationId: result.conversationId } : {}),
      ...(result.workspaceId ? { workspaceId: result.workspaceId } : {}),
    },
    'commit'
  );
}

export const repoTaskHandler: NodeHandler = {
  mode: 'resumable',
  validate: () => [],
  run: runRepoTask,
  async resume(ctx, checkpoint, event, host) {
    const saved = await read(host, checkpoint, checkpointSchema);
    if (saved.stage === 'start') {
      return waitForTaskCommit(
        host,
        event,
        saved.jobId,
        '会话结束不是交付。提交工作树的固定提交后开始验证'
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

const simpleCheckpointSchema = z.discriminatedUnion('stage', [
  z.object({ stage: z.literal('start'), jobId: idSchema }),
  z.object({ stage: z.literal('commit'), taskId: idSchema, formId: idSchema }),
  repoTaskCommitRequestSchema.extend({ stage: z.literal('validate-commit'), jobId: idSchema }),
]);

export const simpleRepoTaskHandler: NodeHandler = {
  mode: 'resumable',
  validate: () => [],
  run: runRepoTask,
  async resume(ctx, checkpoint, event, host) {
    const saved = await read(host, checkpoint, simpleCheckpointSchema);
    if (saved.stage === 'start') {
      return waitForTaskCommit(
        host,
        event,
        saved.jobId,
        '请提交当前工作树的固定提交，核对后交给测试'
      );
    }
    if (saved.stage === 'commit') {
      assertEvent(event, 'form', saved.formId);
      const { commit } = taskCommitFormSchema.parse(event.value);
      const candidate = { repositoryId: repository(ctx), commit, taskId: saved.taskId };
      return waitJob(
        host,
        'validate-commit',
        REPO_TASK_COMMIT,
        '等待核对当前工作树中的固定提交',
        candidate,
        { stage: 'validate-commit', ...candidate }
      );
    }
    assertEvent(event, 'job', saved.jobId);
    const result = repoTaskCommitResultSchema.parse(event.value);
    if (result.kind === 'runner-error') return fail(result);
    if (saved.repositoryId !== repository(ctx))
      throw new PluginError('SCOPE_DENIED', '当前提交不属于执行仓库');
    const candidate = await publish(host, 'candidate', 'repo.commit', {
      repositoryId: saved.repositoryId,
      commit: saved.commit,
    });
    return deliver(ctx, host, '开发提交已核对，等待签收后进入测试', {
      outputs: { commit: [candidate] },
      candidate,
      taskId: saved.taskId,
    });
  },
};
