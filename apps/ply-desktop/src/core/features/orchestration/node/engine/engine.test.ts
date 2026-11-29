import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { lockTemplate, type TemplateNode } from '../../api/plugins/graph';
import {
  schemaRef,
  type AttemptContext,
  type Bindings,
  type GrantedHost,
  type Json,
  type NodePlugin,
  type Ref,
  type ResumeEvent,
} from '../../api/plugins/protocol';
import { NodeRegistry } from '../../api/plugins/registry';
import { deliveryReportSchema } from '../../api/plugins/schemas';
import {
  activeWorkflowAttempt,
  selectedWorkflowDelivery,
  workflowAvailability,
  type WorkflowState,
} from '../../api/workflow-state';
import {
  createWorkflowEngine,
  createWorkflowState,
  type EngineHost,
  type EnginePersistence,
  type HostRequest,
  type WorkflowSnapshot,
} from './engine';

const doc = schemaRef('test.document');
const report = schemaRef('delivery.report');
const checkpoint = schemaRef('workbench.checkpoint');
const config = schemaRef('test.config');
const ref: Ref = { ...doc, id: 'initial', revision: '1' };
const caps = ['artifact.read', 'artifact.publish'].map((id) => ({ id, required: true, major: 1 }));

function registry() {
  const r = new NodeRegistry();
  r.registerSchema(doc, z.string());
  r.registerSchema(config, z.strictObject({}));
  r.registerSchema(report, deliveryReportSchema);
  r.registerSchema(checkpoint, z.strictObject({ artifact: z.custom<Ref>() }));
  r.registerService({ id: 'artifact.read', major: 1 });
  r.registerService({ id: 'artifact.publish', major: 1 });
  r.registerService({ id: 'test.job', major: 1, request: z.string(), result: z.string() });
  r.registerService({ id: 'test.job', major: 2, request: z.string(), result: z.number() });
  return r;
}

async function publishDoc(
  ctx: AttemptContext,
  host: GrantedHost,
  value: string,
  check: 'pass' | 'needs-work' = 'pass'
) {
  const outputs: Bindings = { doc: [await host.artifact!.publish!('doc', doc, value)] };
  const evidence = await host.artifact!.publish!('report', report, {
    summary: value,
    inputs: ctx.inputs,
    outputs,
    verification: [],
    questions: [],
  });
  return { kind: 'delivered' as const, check, outputs, report: evidence };
}

function simplePlugin(type = 'test.simple', decision: 'owner' | 'none' = 'owner'): NodePlugin {
  return {
    manifest: {
      type,
      version: '1.0.0',
      protocol: 1,
      title: '测试节点',
      scope: 'requirement',
      inputs: [
        { ...doc, name: 'input', count: 'optional' },
        { ...doc, name: 'extra', count: 'optional' },
      ],
      outputs: [{ ...doc, name: 'doc', count: 'one' }],
      configSchema: config,
      capabilities: caps,
      decision,
    },
    handler: {
      mode: 'once',
      validate: () => [],
      async run(ctx, host) {
        return publishDoc(ctx, host, ctx.attemptId);
      },
    },
  };
}

function waitPlugin(major = 1, required = true): NodePlugin {
  const { manifest, handler } = simplePlugin('test.wait');
  return {
    manifest: {
      ...manifest,
      capabilities: [...caps, { id: 'test.job', required, major }],
    },
    handler: {
      mode: 'resumable',
      validate: handler.validate,
      async run(ctx, host) {
        const [artifact] = ctx.inputs.input;
        const job = await host.jobs!.startOrGet('run', { id: 'test.job', major }, 'fixed');
        const cursor = await host.artifact!.publish!('checkpoint', checkpoint, { artifact });
        return {
          kind: 'waiting',
          reason: '等验证',
          checkpoint: cursor,
          request: { kind: 'job', id: job.id },
        };
      },
      async resume(ctx, cursor, event, host) {
        expect(await host.artifact!.read!(cursor)).toEqual({ artifact: ref });
        return publishDoc(ctx, host, String(event.value));
      },
    },
  };
}

const source = (nodeId: string) => [{ kind: 'output' as const, nodeId, port: 'doc' }];
const asset = [{ kind: 'artifact' as const, ref }];
function node(
  id: string,
  inputs: TemplateNode['inputs'] = {},
  deps: TemplateNode['deps'] = [],
  type = 'test.simple'
): TemplateNode {
  return { id, type, version: '1.0.0', scope: {}, config: {}, inputs, deps };
}

function setup(
  nodes: TemplateNode[],
  plugins: NodePlugin[],
  options: Partial<EngineHost> = {},
  isPluginEnabled?: (id: string) => boolean
) {
  const r = registry();
  plugins.forEach((plugin) => r.register(plugin));
  const template = lockTemplate(r, { id: 'test', title: '测试模板', version: '1', nodes });
  const state = createWorkflowState(template, ['repo'], [{ ref, value: '固定输入' }]);
  let value: WorkflowSnapshot = { revision: 0, state };
  const persistence: EnginePersistence = {
    async load() {
      return structuredClone(value);
    },
    async save(_id, revision, next) {
      if (value.revision !== revision) return false;
      // Production DB writes the versioned snapshot as strict JSON.
      z.json().parse(next);
      value = { state: structuredClone(next), revision: revision + 1 };
      return true;
    },
  };
  const host: EngineHost = {
    services: new Map([['test.job', 1]]),
    start: vi.fn(async () => ({ id: 'job' })),
    recover: vi.fn(async () => ({ id: 'job' })),
    readJob: vi.fn(async () => null),
    cancel: vi.fn(async () => undefined),
    ...options,
  };
  let ids = 0;
  const fresh = () =>
    createWorkflowEngine({
      registry: r,
      host,
      persistence,
      isPluginEnabled,
      id: () => 'attempt-' + ++ids,
    });
  const latest = () => value.state;
  const update = (edit: (state: WorkflowState) => void) => edit(value.state);
  return { engine: fresh(), fresh, latest, update, host, snapshot: () => value };
}

function approved(
  engine: ReturnType<typeof createWorkflowEngine>,
  state: WorkflowState,
  nodeId: string
) {
  const delivery = selectedWorkflowDelivery(state, nodeId);
  if (!delivery) throw new Error('test delivery missing');
  return engine.decide('req', '负责人', [{ nodeId, deliveryId: delivery.id }], 'accept', '');
}

it('keeps retired nodes and artifacts without blocking the rest of the queue after restart', async () => {
  const { fresh, latest, update } = setup([node('current')], [simplePlugin()]);
  const historicalArtifact = {
    ref: { ...schemaRef('legacy.record'), id: 'retired-output', revision: '1' },
    attemptId: 'retired-attempt',
    value: { output: '已记录的执行结果' },
  };
  update((state) => {
    // A previously persisted locked graph is not recompiled on restart.
    state.template.nodes.unshift(node('retired', {}, [], 'ply.legacy'));
    state.artifacts.push(historicalArtifact);
    state.dispatchEnabled = true;
  });

  const restarted = fresh();
  await restarted.recover('req');
  await restarted.dispatchReady('req');
  await expect(restarted.start('req', 'retired')).rejects.toMatchObject({
    code: 'MISSING_PLUGIN',
  });
  expect(activeWorkflowAttempt(latest(), 'current')?.status).toBe('delivered');
  expect(latest().artifacts).toContainEqual(historicalArtifact);
  expect(latest().template.nodes[0]).toMatchObject({ type: 'ply.legacy', version: '1.0.0' });
});

describe('explicit revision baselines', () => {
  it('pins just the selected output and the owner feedback when a signed document is revised', async () => {
    const plugin = simplePlugin();
    plugin.manifest.revisionOutput = 'doc';
    const seen: AttemptContext['revision'][] = [];
    const baselineValues: Json[] = [];
    let notAllowed: Ref | undefined;
    plugin.handler.run = async (ctx, host) => {
      seen.push(ctx.revision);
      if (ctx.revision && notAllowed) {
        baselineValues.push(await host.artifact!.read!(ctx.revision.previous));
        await expect(host.artifact!.read!(notAllowed)).rejects.toMatchObject({
          code: 'SCOPE_DENIED',
        });
      }
      return publishDoc(ctx, host, ctx.attemptId);
    };
    const { engine, latest, fresh } = setup([node('analysis')], [plugin]);
    await engine.start('req', 'analysis');
    await approved(engine, latest(), 'analysis');
    const prior = selectedWorkflowDelivery(latest(), 'analysis')!;
    notAllowed = prior.report;
    await engine.revise('req', 'analysis', '补充回滚条件');
    await fresh().start('req', 'analysis');
    expect(seen).toEqual([undefined, { previous: prior.outputs.doc[0], reason: '补充回滚条件' }]);
    expect(baselineValues).toEqual([prior.attemptId]);
    expect(activeWorkflowAttempt(latest(), 'analysis')?.revision).toEqual(seen[1]);
    expect(selectedWorkflowDelivery(latest(), 'analysis')?.id).not.toBe(prior.id);
    expect(latest().decisions.map(({ deliveryId }) => deliveryId)).toEqual([prior.id]);
  });
});

describe('workflow plugin enablement', () => {
  it('blocks manual, batch and automatic starts without writing failed attempts', async () => {
    let enabled = false;
    const { engine, latest } = setup(
      [node('disabled', {}, [], 'test.switchable'), node('enabled')],
      [simplePlugin('test.switchable'), simplePlugin()],
      {},
      (id) => id !== 'test.switchable' || enabled
    );
    await expect(engine.start('req', 'disabled')).rejects.toMatchObject({
      code: 'PLUGIN_DISABLED',
    });
    expect(latest().attempts).toEqual([]);
    expect(await engine.startReady('req')).toEqual([{ status: 'fulfilled', value: undefined }]);
    await engine.dispatchReady('req');
    expect(latest().deliveries.map((item) => item.nodeId)).toEqual(['enabled']);
    expect(latest().attempts.map((item) => item.nodeId)).toEqual(['enabled']);
    enabled = true;
    await engine.dispatchReady('req');
    expect(latest().deliveries.map((item) => item.nodeId)).toEqual(['enabled', 'disabled']);
  });

  it('retains waiting checkpoints and pending results until the plugin is re-enabled', async () => {
    let enabled = true;
    const { engine, fresh, host, latest, update } = setup(
      [node('a', { input: asset }, [], 'test.wait')],
      [waitPlugin()],
      {},
      () => enabled
    );
    await engine.start('req', 'a');
    const before = structuredClone(activeWorkflowAttempt(latest(), 'a'));
    if (!before?.waiting) throw new Error('test attempt is not waiting');

    enabled = false;
    const readCount = vi.mocked(host.readJob).mock.calls.length;
    await fresh().recover('req');
    expect(host.readJob).toHaveBeenCalledTimes(readCount);
    expect(activeWorkflowAttempt(latest(), 'a')).toEqual(before);

    const event: ResumeEvent = { kind: 'job', id: 'job', eventId: 'done', value: '验证结果' };
    update((state) => {
      state.attempts = [{ ...before, status: 'running', pendingEvent: event }];
    });
    const restarted = fresh();
    await restarted.recover('req');
    expect(activeWorkflowAttempt(latest(), 'a')).toMatchObject({
      status: 'running',
      waiting: before.waiting,
      pendingEvent: event,
      consumedEvents: [],
    });

    enabled = true;
    await restarted.recover('req');
    expect(activeWorkflowAttempt(latest(), 'a')).toMatchObject({
      status: 'delivered',
      consumedEvents: [event],
    });
    expect(host.start).toHaveBeenCalledTimes(1);
  });

  it('allows a disabled waiting attempt to be cancelled but not resumed from a form', async () => {
    let enabled = true;
    const { engine, host, latest, update } = setup(
      [node('a', { input: asset }, [], 'test.wait')],
      [waitPlugin()],
      {},
      () => enabled
    );
    await engine.start('req', 'a');
    const before = structuredClone(activeWorkflowAttempt(latest(), 'a'));
    if (!before?.waiting) throw new Error('test attempt is not waiting');
    before.waiting.request = { kind: 'form', id: 'form', schema: doc };
    update((state) => {
      state.attempts = [before];
    });
    enabled = false;
    await expect(
      engine.resumeForm('req', 'a', before.id, 'form', 'filled', '已提交')
    ).rejects.toMatchObject({ code: 'PLUGIN_DISABLED' });
    expect(activeWorkflowAttempt(latest(), 'a')?.pendingEvent).toBeUndefined();
    await engine.cancel('req', 'a', before.id);
    expect(host.cancel).toHaveBeenCalledTimes(1);
    expect(activeWorkflowAttempt(latest(), 'a')?.status).toBe('cancelled');
  });

  it('allows an invocation already handed to the plugin to finish after disabling it', async () => {
    let enabled = true;
    let markRunning!: () => void;
    let release!: () => void;
    const running = new Promise<void>((resolve) => {
      markRunning = resolve;
    });
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const plugin = simplePlugin();
    const original = plugin.handler.run;
    plugin.handler.run = async (ctx, host) => {
      markRunning();
      await hold;
      return original(ctx, host);
    };
    const { engine, latest } = setup([node('a')], [plugin], {}, () => enabled);
    const start = engine.start('req', 'a');
    await running;
    enabled = false;
    release();
    await start;

    const delivery = selectedWorkflowDelivery(latest(), 'a');
    if (!delivery) throw new Error('test delivery missing');
    await approved(engine, latest(), 'a');
    expect(latest().decisions[0]?.deliveryId).toBe(delivery.id);
    const preview = await engine.previewRollback('req', 'a', null);
    await engine.rollback('req', 'a', null, preview.revision);
    expect(selectedWorkflowDelivery(latest(), 'a')).toBeUndefined();
    expect(latest().deliveries).toContainEqual(delivery);
  });
});

describe('workflow plug-in capability boundary', () => {
  it.each([1, 2])('pins a v%s job result across host upgrades and restarts', async (major) => {
    const plugin = waitPlugin(major, false);
    let event: ResumeEvent | null = null;
    const { engine, fresh, host, latest, update } = setup(
      [node('a', { input: asset }, [], plugin.manifest.type)],
      [plugin],
      {
        services: new Map([['test.job', major]]),
        readJob: vi.fn(async () => event),
      }
    );
    await engine.start('req', 'a');
    expect(host.start).toHaveBeenCalledWith(
      expect.objectContaining({ service: 'test.job', serviceMajor: major })
    );
    expect(latest().operations).toMatchObject([{ service: 'test.job', serviceMajor: major }]);
    if (major === 1) {
      // A workflow written before the engine persisted major versions is still v1.
      update((state) => {
        delete state.operations[0].serviceMajor;
      });
    }
    host.services = new Map([['test.job', major === 1 ? 2 : 1]]);
    event = {
      kind: 'job',
      id: 'job',
      eventId: 'completion',
      value: major === 1 ? 'old format' : 2,
    };
    await fresh().recover('req');
    expect(host.readJob).toHaveBeenLastCalledWith(expect.any(Object), 'job', {
      id: 'test.job',
      major,
    });
    expect(host.start).toHaveBeenCalledTimes(1);
    expect(activeWorkflowAttempt(latest(), 'a')?.consumedEvents).toEqual([event]);
    expect(selectedWorkflowDelivery(latest(), 'a')).toBeDefined();
  });

  it('grants only declared capability versions and declared output schemas', async () => {
    const base = simplePlugin('test.capabilities');
    const job = { id: 'test.job', major: 1 };
    const plugin: NodePlugin = {
      manifest: {
        ...base.manifest,
        capabilities: [
          { id: 'artifact.publish', major: 1, required: true },
          { ...job, required: true },
          { id: 'test.unknown-optional', major: 1, required: false },
        ],
      },
      handler: {
        mode: 'once',
        validate: () => [],
        async run(ctx, sdk) {
          expect(sdk.artifact?.read).toBeUndefined();
          expect(sdk.jobs?.has(job)).toBe(true);
          expect(sdk.jobs?.has({ ...job, major: 2 })).toBe(false);
          expect(sdk.jobs?.has({ id: 'test.ungranted', major: 1 })).toBe(false);
          expect(sdk.jobs?.has({ id: 'test.unknown-optional', major: 1 })).toBe(false);
          for (const denied of [
            { ...job, major: 2 },
            { id: 'test.ungranted', major: 1 },
            { id: 'test.unknown-optional', major: 1 },
            { id: 'artifact.publish', major: 1 },
          ]) {
            await expect(sdk.jobs?.startOrGet('denied', denied, 'fixed')).rejects.toMatchObject({
              code: 'SCOPE_DENIED',
            });
          }
          await expect(
            sdk.artifact?.publish?.('undeclared', schemaRef('other.output'), 'invalid')
          ).rejects.toMatchObject({ code: 'SCOPE_DENIED' });
          const forgedSchema = { ...doc, requirementId: 'other' };
          await expect(
            sdk.artifact?.publish?.('forged-schema', forgedSchema, 'invalid')
          ).rejects.toThrow();
          // An adapter's private result properties are not part of the plug-in ABI.
          expect(await sdk.jobs?.startOrGet('allowed', job, 'fixed')).toEqual({ id: 'job' });
          return publishDoc(ctx, sdk, 'ok');
        },
      },
    };
    const { engine, host, latest } = setup([node('a', {}, [], plugin.manifest.type)], [plugin], {
      services: new Map([
        [job.id, job.major],
        ['test.ungranted', 1],
        ['test.unknown-optional', 1],
      ]),
      start: vi.fn(async () => ({ id: 'job', internalPath: '/private' })),
    });
    await engine.start('req', 'a');
    expect(host.start).toHaveBeenCalledTimes(1);
    expect(latest().operations).toMatchObject([{ key: 'allowed', result: { id: 'job' } }]);
    expect(selectedWorkflowDelivery(latest(), 'a')).toBeDefined();
  });

  it('isolates scoped inputs, the abort signal, and resume data; revokes the prior SDK', async () => {
    const base = waitPlugin();
    const handler = base.handler;
    if (handler.mode !== 'resumable') throw new Error('test handler must be resumable');
    let jobEvent: ResumeEvent | null = null;
    let oldSdk: GrantedHost | undefined;
    const plugin: NodePlugin = {
      ...base,
      handler: {
        ...handler,
        validate(config, inputs) {
          expect(Object.isFrozen(config)).toBe(true);
          expect(Object.isFrozen(inputs)).toBe(true);
          expect(Object.isFrozen(inputs.input[0])).toBe(true);
          return [];
        },
        async run(ctx, sdk) {
          oldSdk = sdk;
          expect(Object.isFrozen(sdk)).toBe(true);
          expect(Object.isFrozen(sdk.artifact)).toBe(true);
          expect(Object.isFrozen(sdk.jobs)).toBe(true);
          expect(Reflect.set(ctx, 'requirementId', 'other')).toBe(false);
          expect(Reflect.set(ctx.repositoryIds, '0', 'other')).toBe(false);
          expect(Reflect.set(ctx.inputs.input[0], 'id', 'other')).toBe(false);
          Object.defineProperty(ctx.signal, 'aborted', { value: true });
          return handler.run(ctx, sdk);
        },
        async resume(ctx, cursor, event, sdk) {
          expect(Reflect.set(cursor, 'id', 'changed')).toBe(false);
          expect(Reflect.set(event, 'value', 'changed')).toBe(false);
          expect(oldSdk?.jobs?.has({ id: 'test.job', major: 1 })).toBe(false);
          await expect(oldSdk?.artifact?.read?.(cursor)).rejects.toMatchObject({
            code: 'CAPABILITY_REVOKED',
          });
          return handler.resume(ctx, cursor, event, sdk);
        },
      },
    };
    const { engine, latest } = setup(
      [node('a', { input: asset }, [], plugin.manifest.type)],
      [plugin],
      {
        start: vi.fn(async ({ context }) => {
          expect(context).toMatchObject({ requirementId: 'req', repositoryIds: ['repo'] });
          expect(context.inputs.input).toEqual([ref]);
          expect(context.signal.aborted).toBe(false);
          return { id: 'job' };
        }),
        readJob: vi.fn(async () => jobEvent),
      }
    );
    await engine.start('req', 'a');
    expect(activeWorkflowAttempt(latest(), 'a')?.status).toBe('waiting');
    jobEvent = { kind: 'job', id: 'job', eventId: 'event', value: 'original' };
    await engine.recover('req');
    expect(activeWorkflowAttempt(latest(), 'a')?.consumedEvents).toEqual([jobEvent]);
    const delivery = selectedWorkflowDelivery(latest(), 'a');
    expect(delivery).toBeDefined();
    expect(
      latest().artifacts.find((artifact) => artifact.ref.id === delivery?.outputs.doc[0].id)
    ).toMatchObject({ value: 'original' });
  });
});

describe('versioned workbench host engine', () => {
  it('runs independent nodes concurrently and separates checked, accepted, and exact-version revisions', async () => {
    const a = node('a', { input: asset });
    const sibling = node('sibling', { input: asset });
    const consumer = node('consumer', { input: source('a') });
    const control = node('control', {}, [{ nodeId: 'a', gate: 'accepted' }]);
    const { engine, latest } = setup([a, sibling, consumer, control], [simplePlugin()]);
    const concurrent = await engine.startReady('req');
    expect(concurrent.map((item) => item.status)).toEqual(['fulfilled', 'fulfilled']);
    expect(latest().deliveries).toHaveLength(2);
    expect(workflowAvailability(latest(), 'consumer').start).toBe(true);
    expect(workflowAvailability(latest(), 'control').start).toBe(false);
    const first = selectedWorkflowDelivery(latest(), 'a');
    await approved(engine, latest(), 'a');
    await approved(engine, latest(), 'a');
    expect(latest().decisions).toHaveLength(1);
    await Promise.all([engine.start('req', 'consumer'), engine.start('req', 'control')]);
    await engine.revise('req', 'a', '更新接口行为');
    await engine.start('req', 'a');
    expect(selectedWorkflowDelivery(latest(), 'a')?.id).not.toBe(first?.id);
    expect(latest().decisions[0].deliveryId).toBe(first?.id);
    expect(latest().reviews.map((item) => item.nodeId)).toEqual(['consumer']);
    expect(selectedWorkflowDelivery(latest(), 'sibling')).toBeDefined();
    expect(selectedWorkflowDelivery(latest(), 'control')).toBeDefined();
    expect(latest().revisions[0]).toMatchObject({ reason: '更新接口行为', affected: ['consumer'] });
  });

  it('recovers following dispatch, accepts late scoped reads, and publishes a single resumed report', async () => {
    let saved: HostRequest | undefined;
    let event: ResumeEvent | null = null;
    const { engine, fresh, host, latest } = setup(
      [node('a', { input: asset }, [], 'test.wait')],
      [waitPlugin()],
      {
        start: vi.fn(async (request) => {
          saved = request;
          return { id: 'job' };
        }),
        readJob: vi.fn(async () => event),
      }
    );
    await engine.start('req', 'a');
    expect(activeWorkflowAttempt(latest(), 'a')?.status).toBe('waiting');
    expect(await saved?.read(ref)).toBe('固定输入');
    await expect(saved?.read({ ...ref, id: 'not-assigned' })).rejects.toMatchObject({
      code: 'SCOPE_DENIED',
    });
    event = { kind: 'job', id: 'job', eventId: 'finished', value: '审核结果' };
    const restarted = fresh();
    await restarted.recover('req');
    await restarted.recover('req');
    expect(host.start).toHaveBeenCalledTimes(1);
    expect(latest().deliveries).toHaveLength(1);
    expect(activeWorkflowAttempt(latest(), 'a')?.consumedEvents).toEqual([event]);
    expect(latest().artifacts.filter((item) => item.ref.kind === report.kind)).toHaveLength(1);
    await expect(saved?.read(ref)).rejects.toMatchObject({ code: 'STALE_ATTEMPT' });
  });

  it('drains an event staged between waiting persistence and release of the prior handler', async () => {
    let release!: () => void;
    let waiting!: () => void;
    const handlerWaiting = new Promise<void>((resolve) => {
      waiting = resolve;
    });
    const releaseHandler = new Promise<void>((resolve) => {
      release = resolve;
    });
    const event: ResumeEvent = { kind: 'job', id: 'job', eventId: 'done', value: '验证结果' };
    let canRead = false;
    const { engine, latest } = setup(
      [node('a', { input: asset }, [], 'test.wait')],
      [waitPlugin()],
      {
        readJob: vi.fn(async () => (canRead ? event : null)),
        release: vi.fn(async () => {
          if (activeWorkflowAttempt(latest(), 'a')?.status === 'waiting' && !canRead) {
            waiting();
            await releaseHandler;
          }
        }),
      }
    );
    const start = engine.start('req', 'a');
    await handlerWaiting;
    canRead = true;
    const recover = engine.recover('req');
    await vi.waitFor(() =>
      expect(activeWorkflowAttempt(latest(), 'a')?.pendingEvent).toEqual(event)
    );
    release();
    await Promise.all([start, recover]);
    expect(latest().deliveries).toHaveLength(1);
  });

  it('pauses on ambiguous dispatch and cancels all reserved effects, not only confirmed job IDs', async () => {
    const cancel = vi.fn(async () => undefined);
    const { engine, fresh, host, latest } = setup(
      [node('a', { input: asset }, [], 'test.wait')],
      [waitPlugin()],
      {
        start: vi.fn(async () => {
          throw new Error('模拟退出：确认未写入');
        }),
        recover: vi.fn(async () => null),
        cancel,
      }
    );
    await engine.start('req', 'a');
    expect(activeWorkflowAttempt(latest(), 'a')?.status).toBe('paused');
    await fresh().recover('req');
    expect(host.start).toHaveBeenCalledTimes(1);
    expect(activeWorkflowAttempt(latest(), 'a')?.failure?.code).toBe('RECONCILIATION_REQUIRED');
    const pending = activeWorkflowAttempt(latest(), 'a');
    if (!pending) throw new Error('test attempt missing');
    await engine.cancel('req', 'a', pending.id);
    expect(cancel).toHaveBeenCalledWith(
      expect.objectContaining({ attemptId: pending.id }),
      [],
      [{ key: 'run', service: 'test.job', serviceMajor: 1, request: 'fixed' }]
    );
    expect(activeWorkflowAttempt(latest(), 'a')?.status).toBe('cancelled');
  });

  it('does not repeat a published report after process exit ', async () => {
    const { engine, fresh, latest, update, host } = setup(
      [node('a', { input: asset }, [], 'test.wait')],
      [waitPlugin()]
    );
    await engine.start('req', 'a');
    const event: ResumeEvent = { kind: 'job', id: 'job', eventId: 'done', value: '结果' };
    const before = structuredClone(activeWorkflowAttempt(latest(), 'a'));
    if (!before) throw new Error('test attempt missing');
    vi.mocked(host.readJob).mockResolvedValue(event);
    await engine.recover('req');
    update((state) => {
      // Simulate a crash after the handler publishes the deterministic report
      // but before the event and final outcome are committed together.
      state.attempts = [{ ...before, status: 'running', pendingEvent: event }];
      state.deliveries = [];
      state.selected = {};
    });
    await fresh().recover('req');
    expect(latest().deliveries).toHaveLength(1);
    expect(latest().artifacts.filter((item) => item.ref.kind === report.kind)).toHaveLength(1);
  });

  it('previews and applies rollback by reverse consumption topology, without touching unrelated work', async () => {
    const a = node('a');
    const c = node('c', { input: source('a'), extra: source('b') });
    const b = node('b', { input: source('a') });
    const sibling = node('sibling', {}, [{ nodeId: 'a', gate: 'checked' }]);
    const { engine, latest, snapshot } = setup([a, c, b, sibling], [simplePlugin()]);
    await engine.start('req', 'a');
    await engine.startReady('req');
    await engine.start('req', 'c');
    const preview = await engine.previewRollback('req', 'a', null);
    expect(preview.affected.map((row) => row.nodeId)).toEqual(['c', 'b']);
    await expect(engine.rollback('req', 'a', null, preview.revision - 1)).rejects.toMatchObject({
      code: 'REVISION_CONFLICT',
    });
    await engine.rollback('req', 'a', null, snapshot().revision);
    expect(Object.keys(latest().active)).toEqual(['sibling']);
    expect(latest().deliveries).toHaveLength(4);
    expect(latest().revisions[0].attemptIds).toEqual(preview.attemptIds);
  });

  it('blocks a missing host capability before creating an execution', async () => {
    const { engine, latest, host } = setup(
      [node('a', { input: asset }, [], 'test.wait')],
      [waitPlugin()],
      { services: new Map() }
    );
    await expect(engine.start('req', 'a')).rejects.toMatchObject({ code: 'MISSING_SERVICE' });
    expect(host.start).not.toHaveBeenCalled();
    expect(latest().attempts).toEqual([]);
  });
});

describe('owner form and decision boundaries', () => {
  it('rejects cancelled form callbacks and preserves a newer attempt', async () => {
    const base = simplePlugin('test.form');
    const plugin: NodePlugin = {
      manifest: base.manifest,
      handler: {
        mode: 'resumable',
        validate: () => [],
        async run(_ctx, host) {
          const cursor = await host.artifact!.publish!('checkpoint', checkpoint, { artifact: ref });
          return {
            kind: 'waiting',
            reason: '填写实际结果',
            checkpoint: cursor,
            request: { kind: 'form', id: 'result', schema: doc },
          };
        },
        async resume(ctx, _cursor, event, host) {
          return publishDoc(ctx, host, String(event.value));
        },
      },
    };
    let enabled = true;
    const { engine, latest } = setup([node('a', {}, [], 'test.form')], [plugin], {}, () => enabled);
    await engine.start('req', 'a');
    const original = activeWorkflowAttempt(latest(), 'a');
    if (!original) throw new Error('test attempt missing');
    await expect(
      engine.resumeForm('req', 'a', original.id, 'other', 'event', 'ok')
    ).rejects.toMatchObject({ code: 'INVALID_EVENT' });
    await expect(
      engine.resumeForm('req', 'a', original.id, 'result', 'event', { invalid: true })
    ).rejects.toThrow();
    await engine.cancel('req', 'a', original.id);
    await engine.revise('req', 'a', '重新验证');
    await engine.start('req', 'a');
    await expect(
      engine.resumeForm('req', 'a', original.id, 'result', 'late', 'ok')
    ).rejects.toMatchObject({ code: 'STALE_ATTEMPT' });
    const running = activeWorkflowAttempt(latest(), 'a');
    if (!running) throw new Error('test attempt missing');
    await engine.resumeForm('req', 'a', running.id, 'result', 'complete', 'ok');
    enabled = false; // A lost acknowledgement may be replayed without invoking a disabled plugin.
    await engine.resumeForm('req', 'a', running.id, 'result', 'complete', 'ok');
    expect(latest().deliveries).toHaveLength(1);
    expect(latest().decisions).toHaveLength(0); // Form completion is not sign-off.
  });

  it('rejects a mismatched candidate and rolls back an entire failed batch of decisions', async () => {
    const base = simplePlugin('test.candidate');
    const plugin: NodePlugin = {
      manifest: base.manifest,
      handler: {
        mode: 'once',
        validate: () => [],
        async run(ctx, host) {
          const candidate = await host.artifact!.publish!('doc', doc, 'candidate');
          const outputs = { doc: [candidate] };
          const evidence = await host.artifact!.publish!('report', report, {
            summary: 'candidate',
            inputs: ctx.inputs,
            outputs,
            candidate,
            verification: [],
            questions: [],
          });
          return {
            kind: 'delivered',
            check: ctx.nodeId === 'a' ? 'pass' : 'needs-work',
            outputs,
            report: evidence,
          };
        },
      },
    };
    const { engine, latest } = setup(
      [node('a', {}, [], 'test.candidate'), node('b', {}, [], 'test.candidate')],
      [plugin]
    );
    await engine.startReady('req');
    const a = selectedWorkflowDelivery(latest(), 'a');
    const b = selectedWorkflowDelivery(latest(), 'b');
    if (!a || !b) throw new Error('test deliveries missing');
    await expect(
      engine.decide(
        'req',
        'owner',
        [{ nodeId: 'a', deliveryId: a.id, candidate: ref }],
        'accept',
        ''
      )
    ).rejects.toMatchObject({ code: 'STALE_DELIVERY' });
    await expect(
      engine.decide(
        'req',
        'owner',
        [
          { nodeId: 'a', deliveryId: a.id, candidate: a.candidate },
          { nodeId: 'b', deliveryId: b.id, candidate: b.candidate },
        ],
        'accept',
        ''
      )
    ).rejects.toMatchObject({ code: 'INVALID_DECISION' });
    expect(latest().decisions).toEqual([]);
    await engine.decide(
      'req',
      'owner',
      [{ nodeId: 'a', deliveryId: a.id, candidate: a.candidate }],
      'accept',
      ''
    );
    expect(latest().decisions[0]).toMatchObject({
      ownerId: 'owner',
      deliveryId: a.id,
      candidate: a.candidate,
    });
  });
});

it('schedules only after explicit activation, gates accepted stages, and holds rollback until restart', async () => {
  const { engine, latest } = setup(
    [
      node('first'),
      node('independent'),
      node('checked', { input: source('first') }),
      node('ownerGate', {}, [{ nodeId: 'first', gate: 'accepted' }]),
    ],
    [simplePlugin()]
  );
  await engine.dispatchReady('req');
  expect(latest().attempts).toHaveLength(0);
  await engine.start('req', 'first');
  await engine.dispatchReady('req');
  expect(
    latest()
      .attempts.map((item) => item.nodeId)
      .sort()
  ).toEqual(['checked', 'first', 'independent']);
  await approved(engine, latest(), 'first');
  await engine.dispatchReady('req');
  expect(latest().attempts).toHaveLength(4);
  const rollback = await engine.previewRollback('req', 'first', null);
  await engine.rollback('req', 'first', null, rollback.revision);
  await engine.dispatchReady('req');
  expect(latest().attempts).toHaveLength(4);
  expect(latest().manualHolds).toMatchObject({ first: ['first'], checked: ['first'] });
  await engine.start('req', 'first');
  await engine.dispatchReady('req');
  expect(
    latest()
      .attempts.map((item) => item.nodeId)
      .slice(4)
  ).toEqual(['first', 'checked']);
});
