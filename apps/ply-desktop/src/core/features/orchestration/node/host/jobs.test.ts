import type * as NodeCrypto from 'node:crypto';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deferred } from '@ply/shared/testing';
import { afterEach, expect, it, vi } from 'vitest';
import { PluginError, type AttemptContext } from '../../api/plugins/protocol';
import type { HostRequest } from '../engine/engine';
import { createWorkbenchJobs } from './jobs';

const hashCalls = vi.hoisted(() => vi.fn());
vi.mock('node:crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeCrypto>();
  return {
    ...actual,
    createHash(...args: Parameters<typeof actual.createHash>) {
      hashCalls(...args);
      return actual.createHash(...args);
    },
  };
});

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

function qualityRequest(markdown = '验收正文不应该复制到作业账本') {
  const verified = {
    service: 'authoring.draft',
    serviceMajor: 1,
    jobIdentity: 'quality-ordinal' as const,
    request: {
      kind: 'requirement.doc',
      inputs: {},
      requirementQualityReview: { markdown, rules: ['仅由持久操作记录存储规则'] },
    },
  };
  return {
    ...request('requirements-quality-review-1'),
    ...verified,
    readOperation: async () => structuredClone(verified),
  };
}

it('验收用轮次索引，无散列或原稿副本；重启时按已持久的原值拒绝换稿', async () => {
  const dir = await directory();
  const run = vi.fn(async () => ({ kind: 'draft', value: { summary: '摘要' } }));
  const input = qualityRequest();
  const first = createWorkbenchJobs({ directory: dir, run });
  hashCalls.mockClear();
  const started = await first.start(input);
  expect(started.id).toBe('quality-1');
  await vi.waitFor(async () =>
    expect(await first.readJob(input.context, started.id)).toMatchObject({
      id: started.id,
      value: { kind: 'draft', value: { summary: '摘要' } },
    })
  );

  const files = await readdir(dir, { recursive: true });
  const row = files.find((path) => path.endsWith('quality-1.json'));
  if (!row) throw new Error('expected a quality job record');
  const ledger = await readFile(join(dir, row), 'utf8');
  expect(row).toMatch(/^quality\//u);
  expect(JSON.parse(ledger)).toMatchObject({
    version: 2,
    key: input.key,
    service: input.service,
    status: 'completed',
  });
  for (const value of ['fingerprint', 'requirementQualityReview', '正文不应该', '存储规则'])
    expect(ledger).not.toContain(value);

  const restarted = createWorkbenchJobs({ directory: dir, run });
  const review = input.request.requirementQualityReview;
  const normalized = {
    requirementQualityReview: { rules: review.rules, markdown: review.markdown },
    inputs: input.request.inputs,
    kind: input.request.kind,
  };
  await expect(restarted.recover({ ...input, request: normalized })).resolves.toEqual(started);
  for (const replacement of [{ markdown: '被替换的正文' }, { rules: ['替换门禁'] }]) {
    await expect(
      restarted.recover({
        ...input,
        request: {
          ...input.request,
          requirementQualityReview: { ...review, ...replacement },
        },
      })
    ).rejects.toMatchObject({ code: 'SCOPE_DENIED' });
  }
  await expect(restarted.start({ ...input, readOperation: undefined })).rejects.toMatchObject({
    code: 'SCOPE_DENIED',
  });
  await expect(
    restarted.readJob({ ...input.context, nodeId: 'other-node' }, started.id)
  ).rejects.toMatchObject({ code: 'SCOPE_DENIED' });
  await expect(restarted.cancel(input.context, [started.id])).resolves.toBeUndefined();
  expect(hashCalls).not.toHaveBeenCalled();
  expect(run).toHaveBeenCalledOnce();
  await expect(restarted.readRecords(input.context)).resolves.toMatchObject([
    { version: 2, key: input.key, status: 'cancelled' },
  ]);
});

it('相同验收轮次只在本轮上下文内运行和停止，路径不会采纳操作键或尝试标识中的分隔符', async () => {
  const first = qualityRequest('第一稿');
  const second = {
    ...qualityRequest('第二稿'),
    context: { ...first.context, requirementId: 'other', attemptId: '../另一个工作流' },
  };
  const blocked = deferred();
  const signals = new Map<string, AbortSignal>();
  const dir = await directory();
  const jobs = createWorkbenchJobs({
    directory: dir,
    run: async ({ request: input, signal }) => {
      signals.set(input.context.requirementId, signal);
      await blocked.promise;
      return { kind: 'draft', value: { summary: '摘要' } };
    },
  });
  hashCalls.mockClear();
  const [a, b] = await Promise.all([jobs.start(first), jobs.start(second)]);
  expect(a.id).toBe(b.id);
  const cancelling = jobs.cancel(second.context, [], [second]);
  await vi.waitFor(() => expect(signals.get('other')?.aborted).toBe(true));
  expect(signals.get(first.context.requirementId)?.aborted).toBe(false);
  blocked.resolve();
  await cancelling;
  await vi.waitFor(async () =>
    expect(await jobs.readJob(first.context, a.id)).toMatchObject({ id: a.id })
  );
  await expect(jobs.readJob(second.context, b.id)).resolves.toBeUndefined();
  await expect(
    jobs.start({ ...first, key: 'requirements-quality-review-../另一轮' })
  ).rejects.toMatchObject({ code: 'SCOPE_DENIED' });
  expect(await readdir(dir)).toEqual(['quality']);
  expect(hashCalls).not.toHaveBeenCalled();
});

it.each([false, true])('未知的 %s 版验收不会在重启后重发', async (marked) => {
  const dir = await directory();
  const input = {
    ...qualityRequest(),
    jobIdentity: marked ? ('quality-ordinal' as const) : undefined,
  };
  const onSettled = vi.fn();
  const run = vi.fn(async () => {
    throw new PluginError('DISPATCH_UNKNOWN', '投递确认丢失');
  });
  const before = createWorkbenchJobs({ directory: dir, run, onSettled });
  const { id } = await before.start(input);
  expect(id).toMatch(marked ? /^quality-1$/u : /^[0-9a-f]{64}$/u);
  await vi.waitFor(() => expect(onSettled).toHaveBeenCalledOnce());
  const restarted = createWorkbenchJobs({ directory: dir, run });
  await expect(restarted.recover(input)).resolves.toBeNull();
  await expect(restarted.start(input)).rejects.toMatchObject({ code: 'DISPATCH_UNKNOWN' });
  await expect(restarted.readJob(input.context, id)).resolves.toBeUndefined();
  await expect(restarted.cancel(input.context, [], [input])).rejects.toMatchObject({
    code: 'RECONCILIATION_REQUIRED',
  });
  expect(run).toHaveBeenCalledOnce();
});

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
