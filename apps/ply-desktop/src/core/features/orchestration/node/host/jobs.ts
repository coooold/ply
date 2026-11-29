import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, readdir, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { KeyedMutex } from '@ply/shared/concurrency';
import { redactSecrets } from '@ply/shared/logger';
import { z } from 'zod';
import {
  jsonSchema,
  PluginError,
  type AttemptContext,
  type CapabilityRef,
  type Json,
} from '../../api/plugins/protocol';
import type { HostRequest } from '../engine/engine';

export const workspaceMetadataSchema = z.object({
  taskId: z.string(),
  conversationId: z.string().optional(),
  workspaceId: z.string(),
  repositoryId: z.string(),
  projectId: z.string(),
  repositoryPath: z.string(),
  path: z.string(),
  branch: z.string(),
  baselineCommit: z.string(),
  requirementId: z.string(),
  attemptId: z.string(),
  nodeId: z.string(),
  provenance: z.enum(['task-service', 'engine-private']),
  exposed: z.boolean().optional(),
});
export type AttemptWorkspace = z.infer<typeof workspaceMetadataSchema>;

const jobSchema = z.object({
  version: z.literal(1),
  requirementId: z.string(),
  attemptId: z.string(),
  nodeId: z.string(),
  fingerprint: z.string(),
  service: z.string(),
  serviceMajor: z.number().int().positive().optional(),
  status: z.enum(['dispatched', 'completed', 'unknown', 'cancelled']),
  workspace: workspaceMetadataSchema.optional(),
  result: jsonSchema.optional(),
});
type Job = z.infer<typeof jobSchema>;

export function canonicalJson(value: Json): string {
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  if (value !== null && typeof value === 'object') {
    return (
      '{' +
      Object.keys(value)
        .sort()
        .map((key) => JSON.stringify(key) + ':' + canonicalJson(value[key]))
        .join(',') +
      '}'
    );
  }
  return JSON.stringify(value);
}

function effectIdentity(
  request: Pick<HostRequest, 'context' | 'key' | 'service' | 'serviceMajor' | 'request'>
) {
  const { context, key, service, serviceMajor = 1 } = request;
  const { requirementId, attemptId, nodeId } = context;
  const id = createHash('sha256')
    .update(JSON.stringify([requirementId, nodeId, attemptId, key]))
    .digest('hex');
  const fingerprint = createHash('sha256')
    // Keep v1 fingerprints identical to those stored by the previous host.
    .update(
      canonicalJson({
        service,
        request: request.request,
        ...(serviceMajor !== 1 && { serviceMajor }),
      })
    )
    .digest('hex');
  return { id, fingerprint, requirementId, nodeId, attemptId };
}

type Owner = Pick<AttemptContext, 'requirementId' | 'attemptId' | 'nodeId'>;

export type WorkbenchJobExecutor = (input: {
  id: string;
  request: HostRequest;
  signal: AbortSignal;
  rememberWorkspace(workspace: AttemptWorkspace): Promise<void>;
}) => Promise<Json>;

export function createWorkbenchJobs(options: {
  directory: string;
  run: WorkbenchJobExecutor;
  cancel?(workspace: AttemptWorkspace): Promise<void>;
  reconcile?(
    id: string,
    service: string,
    workspace: AttemptWorkspace,
    serviceMajor: number
  ): Promise<Json | undefined>;
  onSettled?(requirementId: string, id: string): void;
  onWorkspaceChanged?(requirementId: string): void;
}) {
  const lanes = new KeyedMutex();
  const running = new Map<string, { abort: AbortController; promise: Promise<void> }>();

  function attemptDirectory(context: Owner) {
    const key = createHash('sha256')
      .update(JSON.stringify([context.requirementId, context.nodeId, context.attemptId]))
      .digest('hex');
    return join(options.directory, key);
  }

  function file(context: Owner, id: string) {
    if (!/^[0-9a-f]{64}$/u.test(id)) throw new PluginError('SCOPE_DENIED', '作业标识无效。');
    return join(attemptDirectory(context), id + '.json');
  }

  async function load(context: Owner, id: string) {
    const raw = await readFile(file(context, id), 'utf8').catch((error: unknown) => {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
      throw error;
    });
    return raw === undefined ? undefined : jobSchema.parse(JSON.parse(raw));
  }

  async function save(id: string, row: Job) {
    const target = file(row, id);
    await mkdir(dirname(target), { recursive: true, mode: 0o700 });
    const tmp = target + '.' + randomUUID() + '.tmp';
    try {
      const handle = await open(tmp, 'wx', 0o600);
      try {
        await handle.writeFile(JSON.stringify(row));
        await handle.sync();
      } finally {
        await handle.close();
      }
      await rename(tmp, target);
      const directory = await open(dirname(target), 'r');
      try {
        await directory.sync();
      } finally {
        await directory.close();
      }
    } finally {
      await rm(tmp, { force: true });
    }
  }

  async function current(
    context: Pick<AttemptContext, 'requirementId' | 'attemptId' | 'nodeId'>,
    id: string
  ) {
    const row = await load(context, id);
    if (
      row &&
      (context.requirementId !== row.requirementId ||
        context.attemptId !== row.attemptId ||
        context.nodeId !== row.nodeId)
    ) {
      throw new PluginError('SCOPE_DENIED', '本轮无权读取此作业。');
    }
    return row;
  }

  async function confirm(context: Owner, id: string, row: Job) {
    if (
      !options.reconcile ||
      !row.workspace ||
      running.has(id) ||
      (row.status !== 'unknown' && row.status !== 'dispatched')
    )
      return row;
    const recovered = await options.reconcile(
      id,
      row.service,
      row.workspace,
      row.serviceMajor ?? 1
    );
    if (recovered === undefined) return row;
    return lanes.runExclusive(id, async () => {
      const fresh = await current(context, id);
      if (
        !fresh ||
        fresh.fingerprint !== row.fingerprint ||
        (fresh.status !== 'unknown' && fresh.status !== 'dispatched')
      )
        return fresh;
      const completed = { ...fresh, status: 'completed' as const, result: recovered };
      await save(id, completed);
      return completed;
    });
  }

  async function recover(request: HostRequest): Promise<{ id: string } | null> {
    const { id, fingerprint } = effectIdentity(request);
    const row = await current(request.context, id);
    // No side effects occur before a durable acceptance marker. A missing
    // marker proves dispatch never left this host, even if Engine reserved a key.
    if (!row) return start(request);
    if (row.fingerprint !== fingerprint)
      throw new PluginError('SCOPE_DENIED', '相同操作键不能换参数。');
    const known = await confirm(request.context, id, row);
    if (known?.status === 'completed' || (known?.status === 'dispatched' && running.has(id)))
      return { id };
    // A dispatch marker without acknowledgement cannot prove that no task,
    // process, or command was started by the previous desktop process.
    return null;
  }

  async function readRecords(context: Owner, ids?: readonly string[]) {
    const selected =
      ids ??
      (await readdir(attemptDirectory(context))
        .catch((error: unknown) => {
          if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return [];
          throw error;
        })
        .then((entries) =>
          entries
            .filter((entry) => /^[0-9a-f]{64}\.json$/u.test(entry))
            .map((entry) => entry.slice(0, 64))
        ));
    const rows = await Promise.all([...new Set(selected)].map((id) => current(context, id)));
    return rows.filter((row): row is Job => !!row);
  }

  async function start(request: HostRequest): Promise<{ id: string }> {
    const { id, fingerprint, ...owner } = effectIdentity(request);
    return lanes.runExclusive(id, async () => {
      const existing = await current(request.context, id);
      if (existing) {
        if (existing.fingerprint !== fingerprint)
          throw new PluginError('SCOPE_DENIED', '相同操作键不能换参数。');
        if (
          existing.status === 'completed' ||
          (existing.status === 'dispatched' && running.has(id))
        )
          return { id };
        throw new PluginError('DISPATCH_UNKNOWN', '作业派发状态不明，请核对后重试。');
      }
      await save(id, {
        ...owner,
        fingerprint,
        service: request.service,
        serviceMajor: request.serviceMajor ?? 1,
        version: 1,
        status: 'dispatched',
      });
      const abort = new AbortController();
      const promise = Promise.resolve()
        .then(async () => {
          let result: Json;
          try {
            result = await options.run({
              id,
              request,
              signal: abort.signal,
              rememberWorkspace: (workspace) =>
                lanes.runExclusive(id, async () => {
                  const status = await current(request.context, id);
                  if (!status || status.status !== 'dispatched')
                    throw new PluginError('STALE_ATTEMPT', '本轮作业已停止。');
                  await save(id, { ...status, workspace });
                  options.onWorkspaceChanged?.(owner.requirementId);
                }),
            });
          } catch (error) {
            if (error instanceof PluginError && error.code === 'DISPATCH_UNKNOWN') {
              await lanes.runExclusive(id, async () => {
                const status = await current(request.context, id);
                if (status?.status === 'dispatched')
                  await save(id, { ...status, status: 'unknown' });
              });
              options.onSettled?.(owner.requirementId, id);
              return;
            }
            result = {
              kind: 'runner-error',
              ...(error instanceof PluginError ? { code: error.code } : {}),
              message: redactSecrets(error instanceof Error ? error.message : '作业失败。').slice(
                0,
                2048
              ),
            };
          }
          const settled = await lanes.runExclusive(id, async () => {
            const status = await current(request.context, id);
            if (!status || status.status !== 'dispatched' || abort.signal.aborted) return false;
            await save(id, { ...status, status: 'completed', result });
            return true;
          });
          if (settled) options.onSettled?.(owner.requirementId, id);
        })
        .finally(() => running.delete(id));
      running.set(id, { abort, promise });
      void promise.catch(() => {
        // A failed acknowledgement leaves the dispatch marker intact. The
        // workflow reconciles it as unknown, never as a second dispatch.
        options.onSettled?.(owner.requirementId, id);
      });
      return { id };
    });
  }

  return {
    recover,
    start,
    async readJob(context: AttemptContext, id: string, capability?: CapabilityRef) {
      const found = await current(context, id);
      if (
        found &&
        capability &&
        (found.service !== capability.id || (found.serviceMajor ?? 1) !== capability.major)
      ) {
        throw new PluginError('SCOPE_DENIED', '作业不属于所请求的能力版本。');
      }
      const job = found ? await confirm(context, id, found) : undefined;
      if (job?.status === 'completed' && job.result !== undefined) {
        return { kind: 'job' as const, id, eventId: id, value: job.result };
      }
      return job?.status === 'dispatched' && running.has(id) ? null : undefined;
    },
    async cancel(
      context: AttemptContext,
      ids: string[],
      pendingEffects: Pick<HostRequest, 'key' | 'service' | 'serviceMajor' | 'request'>[] = []
    ) {
      const pendingIds = pendingEffects.map((effect) => effectIdentity({ context, ...effect }));
      for (const { id, fingerprint } of pendingIds) {
        const job = await current(context, id);
        if (job && job.fingerprint !== fingerprint) {
          throw new PluginError('RECONCILIATION_REQUIRED', '无法确认待注销作业的派发参数。');
        }
      }
      for (const id of new Set([...ids, ...pendingIds.map(({ id }) => id)])) {
        // Confirm owner before attempting to abort a running job.
        const found = await current(context, id);
        const initial = found ? await confirm(context, id, found) : undefined;
        if (!initial && ids.includes(id)) {
          throw new PluginError('RECONCILIATION_REQUIRED', '找不到已确认作业的停止凭据。');
        }
        if (!initial || initial.status === 'cancelled') continue;
        const pending = running.get(id);
        if (!pending && (initial.status === 'dispatched' || initial.status === 'unknown')) {
          if (initial.workspace) await options.cancel?.(initial.workspace);
          throw new PluginError('RECONCILIATION_REQUIRED', '旧作业状态不明，已暂停清理。');
        }
        pending?.abort.abort();
        await pending?.promise.catch(() => undefined);
        await lanes.runExclusive(id, async () => {
          const job = await current(context, id);
          if (!job) return;
          if (job.workspace) await options.cancel?.(job.workspace);
          await save(id, { ...job, status: 'cancelled' });
        });
      }
    },
    async workspaces(context: Owner, ids?: readonly string[]) {
      const rows = await readRecords(context, ids);
      return rows.flatMap((row) => (row.workspace ? [row.workspace] : []));
    },
    readRecords,
    async dispose() {
      const outstanding = [...running.values()];
      for (const { abort } of outstanding) abort.abort();
      await Promise.allSettled(outstanding.map(({ promise }) => promise));
    },
  };
}
