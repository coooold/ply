import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, readdir, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { KeyedMutex } from '@ply/shared/concurrency';
import { redactSecrets } from '@ply/shared/logger';
import { z } from 'zod';
import { AUTHORING_DRAFT } from '../../api/plugins/capabilities';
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

const jobFields = z.object({
  requirementId: z.string(),
  attemptId: z.string(),
  nodeId: z.string(),
  service: z.string(),
  serviceMajor: z.number().int().positive().optional(),
  status: z.enum(['dispatched', 'completed', 'unknown', 'cancelled']),
  workspace: workspaceMetadataSchema.optional(),
  result: jsonSchema.optional(),
});
const jobSchema = z.discriminatedUnion('version', [
  jobFields.extend({ version: z.literal(1), fingerprint: z.string() }),
  jobFields.extend({ version: z.literal(2), key: z.string() }),
]);
type Job = z.infer<typeof jobSchema>;
type Effect = Pick<HostRequest, 'key' | 'service' | 'serviceMajor' | 'request' | 'jobIdentity'>;
type LedgerIdentity = { id: string } & (
  | { version: 1; fingerprint: string }
  | { version: 2; key: string }
);
const legacyJobId = /^[0-9a-f]{64}$/u;
const qualityJobId = /^quality-(0|[1-9][0-9]{0,15})$/u;
const qualityOperationKey =
  /^(?:requirements|technical-design)-quality-review-(0|[1-9][0-9]{0,15})$/u;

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

function effectIdentity(request: Effect & { context: Owner }): LedgerIdentity {
  const { context, key, service, serviceMajor = 1 } = request;
  if (request.jobIdentity === 'quality-ordinal') {
    const ordinal = qualityOperationKey.exec(key)?.[1];
    const payload = request.request;
    if (
      ordinal === undefined ||
      !Number.isSafeInteger(Number(ordinal)) ||
      service !== AUTHORING_DRAFT.id ||
      serviceMajor !== AUTHORING_DRAFT.major ||
      payload === null ||
      typeof payload !== 'object' ||
      Array.isArray(payload) ||
      payload.kind !==
        (key.startsWith('technical-design-') ? 'technical.doc' : 'requirement.doc') ||
      !payload.requirementQualityReview
    ) {
      throw new PluginError('SCOPE_DENIED', '文档验收作业标识无效。');
    }
    return { id: 'quality-' + ordinal, version: 2, key };
  }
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
  return { id, version: 1, fingerprint };
}

type Owner = Pick<AttemptContext, 'requirementId' | 'attemptId' | 'nodeId'>;

function matchesEffect(
  row: Job,
  effect: Pick<Effect, 'service' | 'serviceMajor'>,
  identity: LedgerIdentity
) {
  return (
    row.service === effect.service &&
    (row.serviceMajor ?? 1) === (effect.serviceMajor ?? 1) &&
    (row.version === 1 && identity.version === 1
      ? row.fingerprint === identity.fingerprint
      : row.version === 2 && identity.version === 2 && row.key === identity.key)
  );
}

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

  function qualityAttemptDirectory(context: Owner) {
    // The engine allocates attempt IDs globally. Encode only that ID so a long
    // custom node name cannot grow a path, and use lowercase ASCII even on
    // case-insensitive filesystems. Read/write still check the complete owner.
    const attempt = Buffer.from(JSON.stringify(context.attemptId)).toString('hex');
    return join(options.directory, 'quality', ...(attempt.match(/.{1,120}/gu) ?? []), 'jobs');
  }

  function file(context: Owner, id: string) {
    if (qualityJobId.test(id)) return join(qualityAttemptDirectory(context), id + '.json');
    if (!legacyJobId.test(id)) throw new PluginError('SCOPE_DENIED', '作业标识无效。');
    return join(attemptDirectory(context), id + '.json');
  }

  function lane(context: Owner, id: string) {
    // Legacy IDs included the complete owner. An ordinal is only attempt-local.
    return qualityJobId.test(id) ? file(context, id) : id;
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
        context.nodeId !== row.nodeId ||
        row.version !== (qualityJobId.test(id) ? 2 : 1) ||
        (row.version === 2 &&
          (row.service !== AUTHORING_DRAFT.id ||
            row.serviceMajor !== AUTHORING_DRAFT.major ||
            qualityOperationKey.exec(row.key)?.[1] !== qualityJobId.exec(id)?.[1])))
    ) {
      throw new PluginError('SCOPE_DENIED', '本轮无权读取此作业。');
    }
    return row;
  }

  async function confirm(context: Owner, id: string, row: Job) {
    const lock = lane(context, id);
    if (
      !options.reconcile ||
      !row.workspace ||
      running.has(lock) ||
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
    return lanes.runExclusive(lock, async () => {
      const fresh = await current(context, id);
      if (
        !fresh ||
        !matchesEffect(fresh, row, { id, ...row }) ||
        (fresh.status !== 'unknown' && fresh.status !== 'dispatched')
      )
        return fresh;
      const completed = { ...fresh, status: 'completed' as const, result: recovered };
      await save(id, completed);
      return completed;
    });
  }

  async function verifiedIdentity(request: HostRequest) {
    const identity = effectIdentity(request);
    if (identity.version === 2) {
      // The workflow operation already durably stores the full normalized
      // request. Verify against it, rather than duplicate private Markdown in
      // the job row or trust arbitrary payloads at this boundary on restart.
      // The engine binds this reader to the exact attempt ID and operation key.
      const operation = await request.readOperation?.();
      if (
        !operation ||
        operation.jobIdentity !== 'quality-ordinal' ||
        operation.service !== request.service ||
        (operation.serviceMajor ?? 1) !== (request.serviceMajor ?? 1) ||
        canonicalJson(operation.request) !== canonicalJson(request.request)
      ) {
        throw new PluginError('SCOPE_DENIED', '相同操作键不能换参数。');
      }
    }
    return identity;
  }

  async function recover(request: HostRequest): Promise<{ id: string } | null> {
    const identity = await verifiedIdentity(request);
    const { id } = identity;
    const row = await current(request.context, id);
    // No side effects occur before a durable acceptance marker. A missing
    // marker proves dispatch never left this host, even if Engine reserved a key.
    if (!row) return startRecorded(request, identity);
    if (!matchesEffect(row, request, identity))
      throw new PluginError('SCOPE_DENIED', '相同操作键不能换参数。');
    const known = await confirm(request.context, id, row);
    if (
      known?.status === 'completed' ||
      (known?.status === 'dispatched' && running.has(lane(request.context, id)))
    )
      return { id };
    // A dispatch marker without acknowledgement cannot prove that no task,
    // process, or command was started by the previous desktop process.
    return null;
  }

  async function readRecords(context: Owner, ids?: readonly string[]) {
    const entriesIn = async (dir: string, pattern: RegExp) =>
      (
        await readdir(dir).catch((error: unknown) => {
          if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return [];
          throw error;
        })
      )
        .filter((entry) => entry.endsWith('.json'))
        .map((entry) => entry.slice(0, -5))
        .filter((id) => pattern.test(id));
    const selected =
      ids ??
      (
        await Promise.all([
          entriesIn(attemptDirectory(context), legacyJobId),
          entriesIn(qualityAttemptDirectory(context), qualityJobId),
        ])
      ).flat();
    const rows = await Promise.all([...new Set(selected)].map((id) => current(context, id)));
    return rows.filter((row): row is Job => !!row);
  }

  async function start(request: HostRequest): Promise<{ id: string }> {
    return startRecorded(request, await verifiedIdentity(request));
  }

  async function startRecorded(request: HostRequest, identity: LedgerIdentity) {
    const { id, ...slot } = identity;
    const { requirementId, attemptId, nodeId } = request.context;
    const lock = lane(request.context, id);
    return lanes.runExclusive(lock, async () => {
      const existing = await current(request.context, id);
      if (existing) {
        if (!matchesEffect(existing, request, identity))
          throw new PluginError('SCOPE_DENIED', '相同操作键不能换参数。');
        if (
          existing.status === 'completed' ||
          (existing.status === 'dispatched' && running.has(lock))
        )
          return { id };
        throw new PluginError('DISPATCH_UNKNOWN', '作业派发状态不明，请核对后重试。');
      }
      await save(id, {
        ...slot,
        requirementId,
        attemptId,
        nodeId,
        service: request.service,
        serviceMajor: request.serviceMajor ?? 1,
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
                lanes.runExclusive(lock, async () => {
                  const status = await current(request.context, id);
                  if (!status || status.status !== 'dispatched')
                    throw new PluginError('STALE_ATTEMPT', '本轮作业已停止。');
                  await save(id, { ...status, workspace });
                  options.onWorkspaceChanged?.(requirementId);
                }),
            });
          } catch (error) {
            if (error instanceof PluginError && error.code === 'DISPATCH_UNKNOWN') {
              await lanes.runExclusive(lock, async () => {
                const status = await current(request.context, id);
                if (status?.status === 'dispatched')
                  await save(id, { ...status, status: 'unknown' });
              });
              options.onSettled?.(requirementId, id);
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
          const settled = await lanes.runExclusive(lock, async () => {
            const status = await current(request.context, id);
            if (!status || status.status !== 'dispatched' || abort.signal.aborted) return false;
            await save(id, { ...status, status: 'completed', result });
            return true;
          });
          if (settled) options.onSettled?.(requirementId, id);
        })
        .finally(() => running.delete(lock));
      running.set(lock, { abort, promise });
      void promise.catch(() => {
        // A failed acknowledgement leaves the dispatch marker intact. The
        // workflow reconciles it as unknown, never as a second dispatch.
        options.onSettled?.(requirementId, id);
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
      return job?.status === 'dispatched' && running.has(lane(context, id)) ? null : undefined;
    },
    async cancel(context: AttemptContext, ids: string[], pendingEffects: Effect[] = []) {
      // Pending effects come exclusively from the engine's durable operation
      // records. With the new marker there is no legacy SHA fallback.
      const pendingIds = pendingEffects.map((effect) => ({
        effect,
        identity: effectIdentity({ context, ...effect }),
      }));
      for (const { effect, identity } of pendingIds) {
        const { id } = identity;
        const job = await current(context, id);
        if (job && !matchesEffect(job, effect, identity)) {
          throw new PluginError('RECONCILIATION_REQUIRED', '无法确认待注销作业的派发参数。');
        }
      }
      for (const id of new Set([...ids, ...pendingIds.map(({ identity }) => identity.id)])) {
        // Confirm owner before attempting to abort a running job.
        const found = await current(context, id);
        const initial = found ? await confirm(context, id, found) : undefined;
        if (!initial && ids.includes(id)) {
          throw new PluginError('RECONCILIATION_REQUIRED', '找不到已确认作业的停止凭据。');
        }
        if (!initial || initial.status === 'cancelled') continue;
        const lock = lane(context, id);
        const pending = running.get(lock);
        if (!pending && (initial.status === 'dispatched' || initial.status === 'unknown')) {
          if (initial.workspace) await options.cancel?.(initial.workspace);
          throw new PluginError('RECONCILIATION_REQUIRED', '旧作业状态不明，已暂停清理。');
        }
        pending?.abort.abort();
        await pending?.promise.catch(() => undefined);
        await lanes.runExclusive(lock, async () => {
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
