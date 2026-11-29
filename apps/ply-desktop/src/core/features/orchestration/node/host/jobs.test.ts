import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deferred } from '@ply/shared/testing';
import { afterEach, expect, it, vi } from 'vitest';
import { PluginError, type AttemptContext } from '../../api/plugins/protocol';
import type { HostRequest } from '../engine/engine';
import { createWorkbenchJobs } from './jobs';

const dirs: string[] = [];
async function directory() {
  const dir = await mkdtemp(join(tmpdir(), 'ply-workbench-jobs-'));
  dirs.push(dir);
  return dir;
}
afterEach(async () =>
  Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
);

function request(key = 'dispatch'): HostRequest {
  const context: AttemptContext = {
    requirementId: 'requirement',
    nodeId: 'node',
    attemptId: 'attempt',
    repositoryIds: ['api'],
    repositoryId: 'api',
    inputs: {},
    config: {},
    signal: new AbortController().signal,
  };
  return {
    context,
    key,
    service: 'repo.task',
    request: { repositoryId: 'api' },
    read: async () => null,
  };
}

it('持久化操作键并在重启时补读同一个作业；相同键不同参数拒绝', async () => {
  const dir = await directory();
  const run = vi.fn(async () => ({ kind: 'task', taskId: 'task' }));
  const first = createWorkbenchJobs({ directory: dir, run });
  const input = request();
  const [a, b] = await Promise.all([first.start(input), first.start(input)]);
  expect(a).toEqual(b);
  await vi.waitFor(async () =>
    expect(await first.readJob(input.context, a.id)).toMatchObject({
      kind: 'job',
      id: a.id,
      eventId: a.id,
      value: { taskId: 'task' },
    })
  );
  const restarted = createWorkbenchJobs({ directory: dir, run });
  await expect(restarted.recover(input)).resolves.toEqual(a);
  await expect(restarted.recover({ ...input, serviceMajor: 1 })).resolves.toEqual(a);
  await expect(restarted.start(input)).resolves.toEqual(a);
  await expect(restarted.recover({ ...input, serviceMajor: 2 })).rejects.toMatchObject({
    code: 'SCOPE_DENIED',
  });
  await expect(restarted.start({ ...input, serviceMajor: 2 })).rejects.toMatchObject({
    code: 'SCOPE_DENIED',
  });
  await expect(
    restarted.readJob(input.context, a.id, { id: input.service, major: 2 })
  ).rejects.toMatchObject({ code: 'SCOPE_DENIED' });
  await expect(
    restarted.readJob(input.context, a.id, { id: input.service, major: 1 })
  ).resolves.toMatchObject({ kind: 'job', id: a.id });
  await expect(
    restarted.start({ ...input, request: { repositoryId: 'other' } })
  ).rejects.toMatchObject({ code: 'SCOPE_DENIED' });
  expect(run).toHaveBeenCalledTimes(1);
});

it('派发标志缺失可以安全补派；丢失确认已暂停、不会重新调用执行器', async () => {
  const dir = await directory();
  const input = request();
  const onSettled = vi.fn();
  const uncertainRun = vi.fn(async () => {
    throw new PluginError('DISPATCH_UNKNOWN', '投递确认丢失');
  });
  const first = createWorkbenchJobs({ directory: dir, run: uncertainRun, onSettled });
  const recovered = await first.recover(input);
  expect(recovered).not.toBeNull();
  await vi.waitFor(() => expect(onSettled).toHaveBeenCalledOnce());
  const restarted = createWorkbenchJobs({ directory: dir, run: uncertainRun });
  await expect(restarted.recover(input)).resolves.toBeNull();
  await expect(restarted.start(input)).rejects.toMatchObject({ code: 'DISPATCH_UNKNOWN' });
  if (!recovered) throw new Error('expected job');
  await expect(restarted.readJob(input.context, recovered.id)).resolves.toBeUndefined();
  await expect(restarted.cancel(input.context, [recovered.id])).rejects.toMatchObject({
    code: 'RECONCILIATION_REQUIRED',
  });
  expect(uncertainRun).toHaveBeenCalledOnce();
});

it('不能取消其他批次作业；本轮取消后不收录迟到结果', async () => {
  const dir = await directory();
  const input = request();
  const finished = deferred();
  const entered = deferred<AbortSignal>();
  const jobs = createWorkbenchJobs({
    directory: dir,
    run: async ({ signal }) => {
      entered.resolve(signal);
      await finished.promise;
      return { kind: 'task', taskId: 'late' };
    },
  });
  const { id } = await jobs.start(input);
  const signal = await entered.promise;
  await expect(jobs.cancel({ ...input.context, attemptId: 'other' }, [id])).rejects.toMatchObject({
    code: 'RECONCILIATION_REQUIRED',
  });
  expect(signal.aborted).toBe(false);
  const cancelling = jobs.cancel(input.context, [id]);
  await vi.waitFor(() => expect(signal.aborted).toBe(true));
  finished.resolve();
  await cancelling;
  await expect(jobs.readJob(input.context, id)).resolves.toBeUndefined();
});

it('从原会话的固定派工凭据恢复未知作业，不重发提示', async () => {
  const dir = await directory();
  const input = request();
  const onSettled = vi.fn();
  const run = vi.fn<Parameters<typeof createWorkbenchJobs>[0]['run']>(
    async ({ rememberWorkspace }) => {
      await rememberWorkspace({
        requirementId: input.context.requirementId,
        nodeId: input.context.nodeId,
        attemptId: input.context.attemptId,
        provenance: 'task-service',
        taskId: 'task',
        conversationId: 'owned-conversation',
        projectId: 'project',
        repositoryId: 'api',
        workspaceId: 'workspace',
        repositoryPath: '/repo',
        path: '/checkout',
        branch: 'task-branch',
        baselineCommit: 'base',
      });
      throw new PluginError('DISPATCH_UNKNOWN', '投递确认丢失');
    }
  );
  const first = createWorkbenchJobs({ directory: dir, run, onSettled });
  const { id } = await first.start(input);
  await vi.waitFor(() => expect(onSettled).toHaveBeenCalledOnce());

  const reconcile = vi.fn(async () => ({
    kind: 'task',
    taskId: 'task',
    conversationId: 'owned-conversation',
    workspaceId: 'workspace',
  }));
  const restarted = createWorkbenchJobs({ directory: dir, run, reconcile });
  await expect(restarted.recover(input)).resolves.toEqual({ id });
  expect(reconcile).toHaveBeenCalledWith(
    id,
    'repo.task',
    expect.objectContaining({ conversationId: 'owned-conversation' }),
    1
  );
  await expect(restarted.readJob(input.context, id)).resolves.toMatchObject({
    value: { taskId: 'task', conversationId: 'owned-conversation' },
  });
  expect(run).toHaveBeenCalledOnce();
  expect(reconcile).toHaveBeenCalledOnce();
});
