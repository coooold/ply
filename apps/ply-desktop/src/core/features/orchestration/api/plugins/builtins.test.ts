import { describe, expect, it } from 'vitest';
import { createBuiltinRegistry, createDefaultTemplate } from './builtins';
import {
  bindRequirement,
  buildPlanGraph,
  lockedTemplateSchema,
  lockTemplate,
  validateInitialTemplate,
} from './graph';
import {
  type AttemptContext,
  type GrantedHost,
  type Json,
  type NodeHandler,
  type Ref,
  type SchemaRef,
  PluginError,
  sameRef,
  schemaRef,
} from './protocol';
import { type NodeRegistry, validateBindings } from './registry';

const commit = (char: string) => char.repeat(40);
const scenarios = {
  scenarios: [
    {
      id: 'cancel-once',
      title: '重复取消',
      scope: 'bundle',
      method: 'automatic',
      repositoryIds: ['api', 'web'],
      steps: ['重复提交取消请求'],
      expected: '仅取消一次',
      taskIds: ['endpoint', 'button'],
    },
  ],
};

function fakeHost(registry: NodeRegistry) {
  const values = new Map<string, { ref: Ref; value: Json }>();
  const operations = new Map<string, { request: string; id: string }>();
  let active = true;
  function save(key: string, schema: SchemaRef, value: Json): Ref {
    if (!active) throw new PluginError('STALE_ATTEMPT', '执行已取消');
    const parsed = registry.parse(schema, value);
    const previous = values.get(key);
    if (previous) {
      if (
        previous.ref.kind !== schema.kind ||
        JSON.stringify(previous.value) !== JSON.stringify(parsed)
      ) {
        throw new PluginError('SCOPE_DENIED', '同操作键的制品不能覆盖');
      }
      return previous.ref;
    }
    const ref = { ...schema, id: key, revision: 'r1' };
    values.set(key, { ref, value: parsed });
    return ref;
  }
  const host = {
    artifact: {
      async read(ref) {
        if (!active) throw new PluginError('STALE_ATTEMPT', '执行已取消');
        const entry = values.get(ref.id);
        if (!entry || !sameRef(entry.ref, ref))
          throw new PluginError('SCOPE_DENIED', '制品不在本轮');
        return entry.value;
      },
      async publish(key, schema, value) {
        if (['fake-owner-decision', 'ungranted-report'].includes(schema.kind)) {
          throw new PluginError('SCOPE_DENIED', '超出已授予制品范围');
        }
        return save(key, schema, value);
      },
    },
    jobs: {
      has: ({ id }) => id !== 'authoring.draft',
      async startOrGet(key, { id: service, major }, request) {
        if (!active) throw new PluginError('STALE_ATTEMPT', '执行已取消');
        const parsed = registry.parseServiceRequest(service, request, major);
        const encoded = JSON.stringify([service, parsed]);
        const previous = operations.get(key);
        if (previous) {
          if (previous.request !== encoded)
            throw new PluginError('SCOPE_DENIED', '操作已锁定其他参数');
          return { id: previous.id };
        }
        const id = 'job-' + key;
        operations.set(key, { request: encoded, id });
        return { id };
      },
    },
  } satisfies GrantedHost;
  return {
    host,
    values,
    operations,
    save,
    cancel: () => {
      active = false;
    },
  };
}

function bundleFixture(apiCommit = commit('a')) {
  const registry = createBuiltinRegistry();
  const { host, save, ...hostState } = fakeHost(registry);
  const candidates = [
    save('api-commit', schemaRef('repo.commit'), { repositoryId: 'api', commit: apiCommit }),
    save('web-commit', schemaRef('repo.commit'), { repositoryId: 'web', commit: commit('b') }),
  ];
  const plan = save('scenarios', schemaRef('test.plan'), scenarios);
  const ctx: AttemptContext = {
    requirementId: 'cancel',
    milestoneId: 'unpaid',
    attemptId: 'attempt',
    nodeId: 'combo',
    repositoryIds: ['api', 'web'],
    config: {},
    inputs: { candidates, scenarios: [plan] },
    signal: new AbortController().signal,
  };
  const { handler, manifest } = registry.require('ply.bundle-verify', '1.0.0');
  if (handler.mode !== 'resumable') throw new Error('组合验证应可恢复');
  return { registry, host, handler, manifest, ctx, save, ...hostState };
}

const plan = {
  milestones: [
    {
      id: 'unpaid',
      title: '未支付',
      goal: '可取消未支付订单',
      acceptance: ['用户能够取消'],
      tasks: [
        { id: 'endpoint', repositoryId: 'api', goal: '接口', modulePaths: ['service'] },
        { id: 'audit', repositoryId: 'api', goal: '审计', modulePaths: ['audit'] },
        { id: 'button', repositoryId: 'web', goal: '按钮', modulePaths: [] },
      ],
    },
    {
      id: 'followup',
      title: '复验',
      goal: '完善 API 防重',
      acceptance: ['重复请求只取消一次'],
      tasks: [{ id: 'idempotence', repositoryId: 'api', goal: '防重', modulePaths: ['service'] }],
    },
  ],
};

it('requires signed requirements for modern technical design without changing historical templates', () => {
  const registry = createBuiltinRegistry();
  const legacy = createDefaultTemplate('independent', { legacyRequirements: true });
  expect(() => validateInitialTemplate(registry, legacy)).not.toThrow();
  const mixed = createDefaultTemplate('independent', {
    legacyRequirements: true,
    technicalDesignVersion: '2.0.0',
  });
  expect(() => validateInitialTemplate(registry, mixed)).toThrow(/支持负责人签收的需求分析/u);
});

describe('Markdown document nodes', () => {
  const requirement = {
    title: '订单取消',
    goals: ['用户可以取消订单'],
    successCriteria: ['未支付订单可以取消'],
    outOfScope: ['已支付订单'],
    questions: [],
  };
  const technical = {
    summary: '通过订单接口取消',
    modules: [{ repositoryId: 'api', path: 'service', description: '新增取消接口' }],
    interfaces: [{ id: 'cancel-order', title: '取消', contract: '返回已取消状态' }],
    questions: [],
  };
  const ctx = {
    requirementId: 'cancel',
    attemptId: 'attempt',
    nodeId: 'doc',
    repositoryIds: ['api', 'web'],
    config: { documentInstructions: '按新规则编写文档' },
    inputs: {},
    signal: new AbortController().signal,
  } satisfies AttemptContext;
  const fixtures = [
    ['requirements', 'requirement.doc', 'document', requirement, '# 订单取消'],
    ['technical-design', 'technical.doc', 'document', technical, '# 技术方案'],
    ['test-design', 'test.plan', 'plan', scenarios, '# 测试方案'],
    ['development-plan', 'development.plan', 'plan', plan, '# 开发计划'],
  ] as const;
  const setup = (type: string, draftAvailable = false) => {
    const registry = createBuiltinRegistry();
    const { host, save, operations } = fakeHost(registry);
    const brief = save('brief', schemaRef('requirement.brief'), {
      title: '订单取消',
      goal: '用户可以取消订单',
      repositories: ['api', 'web'].map((repositoryId) => ({
        repositoryId,
        baselineCommit: commit('a'),
      })),
    });
    const { handler, manifest } = registry.require('ply.' + type, '1.0.0');
    if (handler.mode !== 'resumable') throw new Error('文档节点应可恢复');
    return {
      handler,
      manifest,
      operations,
      context: { ...ctx, inputs: { brief: [brief] } },
      host: draftAvailable ? { ...host, jobs: { ...host.jobs, has: () => true } } : host,
    };
  };

  it.each(fixtures)(
    'publishes Markdown and retains structured fields for %s',
    async (type, kind, port, form, heading) => {
      const { handler, host, context, manifest } = setup(type);
      expect(manifest.settings?.[0]).toMatchObject({
        key: 'documentInstructions',
        defaultValue: expect.stringContaining('Mermaid'),
      });
      const waiting = await handler.run(context, host);
      if (waiting.kind !== 'waiting') throw new Error('缺少填写入口');
      expect(await host.artifact.read(waiting.checkpoint)).toMatchObject(context.config);
      const result = await handler.resume(
        context,
        waiting.checkpoint,
        {
          kind: 'form',
          id: kind,
          eventId: 'edit',
          value: form,
        },
        host
      );
      if (result.kind !== 'delivered') throw new Error('缺少交付物');
      expect(await host.artifact.read(result.outputs[port][0])).toEqual({
        ...form,
        markdown: expect.stringContaining(heading),
      });
      if (type === 'technical-design') {
        expect(await host.artifact.read(result.outputs.interfaces[0])).toEqual({
          interfaces: technical.interfaces,
        });
      }
    }
  );

  it('passes the frozen instructions to AI, keeps them after a retryable draft failure, and preserves custom Markdown', async () => {
    const { handler, host, context, operations } = setup('requirements', true);
    const running = await handler.run(context, host);
    if (running.kind !== 'waiting') throw new Error('缺少草案作业');
    expect(JSON.parse(operations.get('draft')?.request ?? '')).toEqual([
      'authoring.draft',
      { kind: 'requirement.doc', inputs: context.inputs, ...context.config },
    ]);
    const editing = await handler.resume(
      context,
      running.checkpoint,
      {
        kind: 'job',
        id: running.request.id,
        eventId: 'draft',
        value: {
          kind: 'runner-error',
          message: '暂不可用',
        },
      },
      host
    );
    if (editing.kind !== 'waiting') throw new Error('缺少人工回退');
    expect(await host.artifact.read(editing.checkpoint)).toMatchObject({
      ...context.config,
      draftError: '暂不可用',
    });
    const markdown = '# 取消\n\n```mermaid\nflowchart LR\n  A --> B\n```\n';
    const result = await handler.resume(
      context,
      editing.checkpoint,
      {
        kind: 'form',
        id: 'requirement.doc',
        eventId: 'edit',
        value: { ...requirement, markdown },
      },
      host
    );
    if (result.kind !== 'delivered') throw new Error('缺少交付物');
    expect(await host.artifact.read(result.outputs.document[0])).toEqual({
      ...requirement,
      markdown,
    });
  });

  it('keeps the legacy shape for already locked attempts without document config', async () => {
    const { handler, host, context } = setup('requirements');
    const oldContext = { ...context, config: {} };
    const waiting = await handler.run(oldContext, host);
    if (waiting.kind !== 'waiting') throw new Error('缺少填写入口');
    expect(await host.artifact.read(waiting.checkpoint)).toEqual({ formId: 'requirement.doc' });
    const result = await handler.resume(
      oldContext,
      waiting.checkpoint,
      {
        kind: 'form',
        id: 'requirement.doc',
        eventId: 'edit',
        value: requirement,
      },
      host
    );
    if (result.kind !== 'delivered') throw new Error('缺少交付物');
    expect(await host.artifact.read(result.outputs.document[0])).toEqual(requirement);
  });
});

describe('versioned static plugin catalog', () => {
  it('keeps previously locked legacy templates readable, but cannot lock them for execution', () => {
    const historical = {
      protocol: 1,
      id: 'old-workflow',
      version: '1',
      title: '旧模板',
      nodes: [
        {
          id: 'record',
          type: 'ply.legacy',
          version: '1.0.0',
          config: { title: '旧节点', prompt: '完成工作', write: false, execution: null },
          scope: {},
          deps: [],
          inputs: {},
        },
      ],
    };

    const parsed = lockedTemplateSchema.parse(historical);
    expect(parsed).toEqual(historical);
    expect(() => lockTemplate(createBuiltinRegistry(), parsed)).toThrow(/未安装/);
  });

  it('has eleven native types; extensions register without scheduler changes', () => {
    const registry = createBuiltinRegistry();
    const byType = new Set(registry.list().map(({ type }) => type));
    expect(byType.has('ply.legacy')).toBe(false);
    expect(byType.size).toBe(11);
    for (const type of ['ply.repo-task', 'ply.manual-acceptance']) {
      expect(registry.require(type, '2.0.0').manifest.version).toBe('2.0.0');
    }
    expect(JSON.parse(JSON.stringify(registry.list()))).toEqual(registry.list());
    const example = registry.require('ply.requirements', '1.0.0');
    const custom = { ...example, manifest: { ...example.manifest, type: 'extension.document' } };
    expect(() => registry.register(example)).toThrow(/重复注册/);
    expect(() =>
      registry.register({ ...custom, manifest: { ...custom.manifest, protocol: 2 as 1 } })
    ).toThrow();
    expect(() =>
      registry.register({
        ...custom,
        manifest: { ...custom.manifest, configSchema: schemaRef('not.registered') },
      })
    ).toThrow(/未注册/);
    registry.register(custom);
    expect(registry.get('extension.document', '1.0.0')?.manifest.type).toBe('extension.document');
    expect(() => registry.require('extension.document', '1.0.1')).toThrow(/未安装/);
    const template = createDefaultTemplate('independent', { legacyRequirements: true });
    template.nodes[0].type = 'extension.document';
    expect(lockTemplate(registry, template).nodes[0].type).toBe('extension.document');
  });

  it('rejects unavailable or wrong-major services without preventing historical report reads', () => {
    const { registry, manifest, operations } = bundleFixture();
    const host = new Map([
      ['artifact.read', 1],
      ['artifact.publish', 1],
      ['verification.run', 2],
    ]);
    expect(() => registry.assertAvailable(manifest, host)).toThrow(/verification.run@1/);
    expect(operations.size).toBe(0);
    expect(
      registry.parse(schemaRef('delivery.report'), {
        summary: '已保存的旧报告',
        inputs: {},
        outputs: {},
        verification: [],
        questions: [],
      })
    ).toMatchObject({ summary: '已保存的旧报告' });
  });

  it('requires matching schemas and cardinality, including implicit input edges in cycle checks', () => {
    const registry = createBuiltinRegistry();
    const template = createDefaultTemplate();
    template.nodes[1].inputs.requirements = [
      { kind: 'output', nodeId: 'test-design', port: 'plan' },
    ];
    expect(() => lockTemplate(registry, template)).toThrow(/循环/);
    template.nodes[1].inputs.requirements = [
      { kind: 'artifact', ref: { ...schemaRef('test.plan'), id: 'artifact', revision: 'r1' } },
    ];
    expect(() => lockTemplate(registry, template)).toThrow(/不匹配/);
    template.nodes[1].inputs.requirements = [];
    expect(() => lockTemplate(registry, template)).toThrow(/数量/);
    template.nodes[1].inputs.requirements = [
      { kind: 'output', nodeId: 'missing', port: 'document' },
    ];
    expect(() => lockTemplate(registry, template)).toThrow(/找不到/);
  });

  it('locks independent same-repository branches and carries forward unchanged Web only for full-combination verification', () => {
    const registry = createBuiltinRegistry();
    const template = createDefaultTemplate('merge-main');
    validateInitialTemplate(registry, template);
    const locked = lockTemplate(
      registry,
      bindRequirement(template, {
        ...schemaRef('requirement.brief'),
        id: 'intake-id',
        revision: 'one',
      })
    );
    template.deliveryStrategy = 'independent';
    const graph = buildPlanGraph(registry, locked, 'development-plan', plan, ['api', 'web']);
    const node = (name: string) => graph.find(({ id }) => id === 'development-plan:' + name);
    const source = (nodeId: string, port: string) => ({
      kind: 'output',
      nodeId: 'development-plan:' + nodeId,
      port,
    });
    expect(node('task:endpoint')?.deps).toEqual([{ nodeId: 'development-plan', gate: 'accepted' }]);
    expect(node('task:audit')?.deps).toEqual(node('task:endpoint')?.deps);
    expect(node('milestone:unpaid:integrate:1')?.inputs.candidates).toEqual([
      source('task:endpoint', 'commit'),
      source('task:audit', 'commit'),
    ]);
    expect(node('task:idempotence')?.inputs.base).toEqual([
      source('milestone:unpaid:integrate:1', 'commit'),
    ]);
    expect(node('task:idempotence')?.deps).toContainEqual({
      nodeId: 'development-plan:milestone:unpaid',
      gate: 'accepted',
    });
    expect(node('milestone:followup:verify')?.inputs.candidates).toEqual([
      source('task:idempotence', 'commit'),
      source('task:button', 'commit'),
    ]);
    expect(node('archive')?.config).toEqual({ strategy: 'merge-main' });
    const disconnectedDraft = structuredClone(plan);
    Object.assign(disconnectedDraft.milestones[1].tasks[0], { baselineCommit: commit('e') });
    expect(() =>
      buildPlanGraph(registry, locked, 'development-plan', disconnectedDraft, ['api', 'web'])
    ).toThrow(/签收版本/);
  });
});

describe('bundle verification contract against a replayable host', () => {
  it.each(['pass', 'fail', 'runner-error'] as const)(
    'distinguishes %s without granting owner approval',
    async (status) => {
      const { ctx, host, handler, manifest, operations, registry, values } = bundleFixture();
      validateBindings(manifest.inputs, ctx.inputs);
      const waiting = await handler.run(ctx, host);
      expect(waiting.kind).toBe('waiting');
      if (waiting.kind !== 'waiting') throw new Error('no waiting');
      // Simulate interruption after dispatch, before waiting persistence: using
      // the same operation key reloads the original job and checkpoint.
      expect(await handler.run(ctx, host)).toEqual(waiting);
      const value: Json =
        status === 'runner-error'
          ? { kind: 'runner-error', message: '组合环境启动失败' }
          : {
              kind: 'verified',
              results: [{ scenarioId: 'cancel-once', status, detail: '验证结果' }],
            };
      const event = { kind: 'job' as const, id: waiting.request.id, eventId: 'done', value };
      const completed = registry.validateOutcome(
        manifest,
        await handler.resume(ctx, waiting.checkpoint, event, host)
      );
      // Simulate replay of waiting plus report already persisted. A repeated
      // callback produces identical output, not a second job or report.
      expect(await handler.resume(ctx, waiting.checkpoint, event, host)).toEqual(completed);
      expect(operations.size).toBe(1);
      expect(values.has('delivery')).toBe(status !== 'runner-error');
      if (status === 'runner-error')
        expect(completed).toMatchObject({ kind: 'failed', code: 'RUNNER_ERROR' });
      else
        expect(completed).toMatchObject({
          kind: 'delivered',
          check: status === 'pass' ? 'pass' : 'needs-work',
        });
      expect(manifest.decision).toBe('none');
      expect(() => registry.validateOutcome(manifest, { ...completed, approved: true })).toThrow();
    }
  );

  it('rejects unauthorized repositories and cancelled callbacks; new candidate has a new combination', async () => {
    const f = bundleFixture();
    await expect(
      f.handler.run({ ...f.ctx, repositoryIds: ['api', 'other'] }, f.host)
    ).rejects.toMatchObject({ code: 'SCOPE_DENIED' });
    expect(f.operations.size).toBe(0);
    const waiting = await f.handler.run(f.ctx, f.host);
    if (waiting.kind !== 'waiting') throw new Error('no waiting');
    await expect(
      f.host.artifact.publish('decision', schemaRef('fake-owner-decision'), {})
    ).rejects.toMatchObject({ code: 'SCOPE_DENIED' });
    f.cancel();
    await expect(
      f.handler.resume(
        f.ctx,
        waiting.checkpoint,
        { kind: 'job', id: waiting.request.id, eventId: 'late', value: {} },
        f.host
      )
    ).rejects.toMatchObject({ code: 'STALE_ATTEMPT' });
    expect(f.values.has('delivery')).toBe(false);
    const later = bundleFixture(commit('c'));
    await later.handler.run(later.ctx, later.host);
    expect(later.values.get('bundle')?.value).not.toEqual(f.values.get('bundle')?.value);
  });

  it('validates CR draft without publishing or signing until a form is submitted', async () => {
    const registry = createBuiltinRegistry();
    const f = fakeHost(registry);
    const { handler } = registry.require('ply.candidate-review', '1.0.0');
    const bundle = f.save('bundle-input', schemaRef('candidate.set'), {
      candidates: [{ repositoryId: 'api', commit: commit('a') }],
    });
    const ctx = { ...bundleFixture().ctx, repositoryIds: ['api'], inputs: { bundle: [bundle] } };
    const host = { ...f.host, jobs: { ...f.host.jobs, has: () => true } };
    const waiting = await handler.run(ctx, host);
    if (waiting.kind !== 'waiting') throw new Error('no waiting');
    const resume = (handler as Extract<NodeHandler, { mode: 'resumable' }>).resume;
    const edited = await resume(
      ctx,
      waiting.checkpoint,
      {
        kind: 'job',
        id: waiting.request.id,
        eventId: 'complete',
        value: { kind: 'draft', value: { summary: '待审草案', findings: [] } },
      },
      host
    );
    expect(edited).toMatchObject({ kind: 'waiting', request: { kind: 'form' } });
    expect(f.values.has('delivery')).toBe(false);
    expect(f.values.get('edit')?.value).toMatchObject({ suggestion: { summary: '待审草案' } });
  });
});

describe('archive contract', () => {
  function archiveFixture(strategy: 'independent' | 'merge-main') {
    const registry = createBuiltinRegistry();
    const f = fakeHost(registry);
    const { handler, manifest } = registry.require('ply.archive', '1.0.0');
    if (handler.mode !== 'resumable') throw new Error('归档需可恢复');
    const bundle = f.save('signed', schemaRef('candidate.set'), {
      candidates: [
        { repositoryId: 'api', commit: commit('a') },
        { repositoryId: 'web', commit: commit('b') },
      ],
    });
    const [combo] = scenarios.scenarios;
    const plan = f.save('test-plan', schemaRef('test.plan'), {
      scenarios: [
        { ...combo, id: 'api', scope: 'repository', repositoryIds: ['api'] },
        { ...combo, id: 'web', scope: 'repository', repositoryIds: ['web'] },
        combo,
        { ...combo, id: 'manual', method: 'manual' },
      ],
    });
    const acceptance = f.save('accepted', schemaRef('manual.acceptance'), {
      candidate: bundle,
      scenarios: plan,
      results: [{ scenarioId: 'manual', detail: '当前签收候选已实测', status: 'pass' }],
    });
    const ctx: AttemptContext = {
      ...bundleFixture().ctx,
      config: { strategy },
      inputs: { bundle: [bundle], acceptance: [acceptance], scenarios: [plan] },
    };
    return { registry, manifest, handler, ctx, ...f };
  }

  it('archives retained independent branches, but refuses partially merged mainline', async () => {
    for (const strategy of ['independent', 'merge-main'] as const) {
      const { handler, ctx, host, values } = archiveFixture(strategy);
      const waiting = await handler.run(ctx, host);
      if (waiting.kind !== 'waiting') throw new Error('必须核对 Git');
      const completed = await handler.resume(
        ctx,
        waiting.checkpoint,
        {
          kind: 'job',
          id: waiting.request.id,
          eventId: 'inspection',
          value: {
            kind: 'delivery',
            repositories: [
              {
                repositoryId: 'api',
                status: strategy === 'independent' ? 'retained' : 'merged',
                signedCommit: commit('a'),
                actualCommit: commit('a'),
              },
              {
                repositoryId: 'web',
                status: strategy === 'independent' ? 'retained' : 'pending',
                signedCommit: commit('b'),
                ...(strategy === 'independent' ? { actualCommit: commit('b') } : {}),
              },
            ],
          },
        },
        host
      );
      expect(completed).toMatchObject({
        kind: 'delivered',
        check: strategy === 'independent' ? 'pass' : 'needs-work',
      });
      expect(values.has('archive')).toBe(strategy === 'independent');
      if (strategy === 'merge-main')
        expect(values.get('delivery')?.value).toMatchObject({ summary: '部分已合入，不能归档' });
    }
  });

  it('retests changed mainline commits and binds manual result and second verification to the actual combination', async () => {
    const { handler, ctx, host, operations, registry, manifest, values } =
      archiveFixture('merge-main');
    const merged: Json = {
      kind: 'delivery',
      repositories: [
        {
          repositoryId: 'api',
          status: 'merged',
          signedCommit: commit('a'),
          actualCommit: commit('c'),
        },
        {
          repositoryId: 'web',
          status: 'merged',
          signedCommit: commit('b'),
          actualCommit: commit('b'),
        },
      ],
    };
    const verified = (scenarioId: string): Json => ({
      kind: 'verified',
      results: [{ scenarioId, detail: '针对实际合入候选', status: 'pass' }],
    });
    let outcome = await handler.run(ctx, host);
    const resume = async (value: Json) => {
      if (outcome.kind !== 'waiting') throw new Error('没有等待项');
      const { request, checkpoint } = outcome;
      outcome = registry.validateOutcome(
        manifest,
        await handler.resume(
          ctx,
          checkpoint,
          {
            kind: request.kind,
            id: request.id,
            eventId: request.id + '-event',
            value,
          },
          host
        )
      );
    };
    await resume(merged);
    await resume(verified('api'));
    await resume(verified('cancel-once'));
    expect(outcome).toMatchObject({
      kind: 'waiting',
      request: { kind: 'form', id: 'archive.reverify' },
    });
    expect(values.has('archive')).toBe(false);
    await resume({
      results: [{ scenarioId: 'manual', detail: '实际组合手工验收通过', status: 'pass' }],
    });
    expect(operations.has('confirm-delivery')).toBe(true);
    await resume(merged);
    expect(outcome).toMatchObject({ kind: 'delivered', check: 'pass' });
    expect(operations.size).toBe(4);
    expect(values.get('actual')?.value).toMatchObject({
      candidates: [
        { repositoryId: 'api', commit: commit('c') },
        { repositoryId: 'web', commit: commit('b') },
      ],
    });
    expect(values.get('archive')?.value).toMatchObject({
      signedCandidate: { id: 'signed' },
      actualCandidate: { id: 'actual' },
    });
  });
});

it('resumes manual acceptance without replacing its checkpoint or signing the candidate', async () => {
  const registry = createBuiltinRegistry();
  const { host, save, values } = fakeHost(registry);
  const { handler, manifest } = registry.require('ply.manual-acceptance', '1.0.0');
  if (handler.mode !== 'resumable') throw new Error('验收需可恢复');
  const candidate = save('candidate-input', schemaRef('candidate.set'), {
    candidates: [{ repositoryId: 'api', commit: commit('a') }],
  });
  const review = save('review-input', schemaRef('candidate.review'), {
    summary: '审查已通过',
    findings: [],
    candidate,
  });
  const testPlan = save('scenarios-input', schemaRef('test.plan'), {
    scenarios: [
      { ...scenarios.scenarios[0], scope: 'repository', method: 'manual', repositoryIds: ['api'] },
    ],
  });
  const ctx: AttemptContext = {
    ...bundleFixture().ctx,
    repositoryIds: ['api'],
    inputs: { bundle: [candidate], review: [review], scenarios: [testPlan] },
  };
  const waiting = await handler.run(ctx, host);
  if (waiting.kind !== 'waiting') throw new Error('人工验收必须等待实测');
  const submitted = await handler.resume(
    ctx,
    waiting.checkpoint,
    {
      kind: 'form',
      id: waiting.request.id,
      eventId: 'finish-manual',
      value: { results: [{ scenarioId: 'cancel-once', status: 'pass', detail: '完成实际尝试' }] },
    },
    host
  );
  expect(registry.validateOutcome(manifest, submitted)).toMatchObject({
    kind: 'delivered',
    check: 'pass',
  });
  expect(values.get('acceptance-checkpoint')?.ref.kind).toBe('workbench.checkpoint');
  expect(values.get('acceptance')?.value).toMatchObject({ candidate });
  expect(manifest.decision).toBe('owner');
});
