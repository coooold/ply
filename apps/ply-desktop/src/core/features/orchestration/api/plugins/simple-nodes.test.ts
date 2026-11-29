import { describe, expect, it, vi } from 'vitest';
import { createBuiltinRegistry, createDefaultTemplate } from './builtins';
import { REPO_TASK_COMMIT } from './capabilities';
import {
  type AttemptContext,
  type GrantedHost,
  type Json,
  type Outcome,
  schemaRef,
} from './protocol';

const registry = createBuiltinRegistry();
const sha = 'f'.repeat(40);

function harness() {
  const artifacts = new Map<string, Json>();
  const host = {
    artifact: {
      read: async (ref) => {
        const value = artifacts.get(ref.id);
        if (value === undefined) throw new Error('Missing artifact: ' + ref.id);
        return value;
      },
      publish: async (key, schema, value) => {
        const parsed = registry.parse(schema, value);
        if (artifacts.has(key)) expect(artifacts.get(key)).toEqual(parsed);
        else artifacts.set(key, parsed);
        return { ...schema, id: key, revision: '1' };
      },
    },
    jobs: {
      has: ({ id, major }) => registry.hasService(id, major),
      startOrGet: vi.fn<NonNullable<GrantedHost['jobs']>['startOrGet']>(
        async (key, { id, major }, request) => {
          registry.parseServiceRequest(id, request, major);
          return { id: key };
        }
      ),
    },
  } satisfies GrantedHost;
  return { artifacts, host };
}

function waiting(outcome: Outcome) {
  if (outcome.kind !== 'waiting') throw new Error('Expected a waiting outcome');
  return outcome;
}

function context(overrides: Partial<AttemptContext>): AttemptContext {
  return {
    requirementId: 'workflow',
    nodeId: 'dev',
    attemptId: 'attempt',
    repositoryIds: ['repository'],
    config: {},
    inputs: {},
    signal: new AbortController().signal,
    ...overrides,
  };
}

describe('简化流程节点', () => {
  it('使完整流程继续锁定旧版开发和人工验收节点', () => {
    const defaultVersions = createDefaultTemplate().developmentPlugins;
    for (const type of ['ply.repo-task', 'ply.manual-acceptance']) {
      expect(defaultVersions?.[type]).toBe('1.0.0');
      expect(registry.require(type, '1.0.0').manifest.version).toBe('1.0.0');
      expect(registry.require(type, '2.0.0').manifest.version).toBe('2.0.0');
    }
  });

  it.each(['validated', 'runner-error'] as const)(
    '只有宿主核对成功才发布固定开发提交（%s）',
    async (kind) => {
      const { host, artifacts } = harness();
      const { handler, manifest } = registry.require('ply.repo-task', '2.0.0');
      if (handler.mode !== 'resumable') throw new Error('Expected resumable handler');
      const ctx = context({
        repositoryId: 'repository',
        config: { goal: '修正校验', modulePaths: [] },
      });
      const provision = waiting(await handler.run(ctx, host));
      const form = waiting(
        await handler.resume(
          ctx,
          provision.checkpoint,
          {
            kind: 'job',
            id: provision.request.id,
            eventId: 'started',
            value: { kind: 'task', taskId: 'native-task' },
          },
          host
        )
      );
      const commit = {
        kind: 'form' as const,
        id: form.request.id,
        eventId: 'commit',
        value: { commit: sha },
      };
      const validation = waiting(await handler.resume(ctx, form.checkpoint, commit, host));
      expect(await handler.resume(ctx, form.checkpoint, commit, host)).toEqual(validation);
      expect(host.jobs.startOrGet).toHaveBeenLastCalledWith('validate-commit', REPO_TASK_COMMIT, {
        repositoryId: 'repository',
        taskId: 'native-task',
        commit: sha,
      });
      expect(artifacts.has('candidate')).toBe(false);
      await expect(
        handler.resume(
          ctx,
          validation.checkpoint,
          { kind: 'job', id: 'another-job', eventId: 'old', value: { kind: 'validated' } },
          host
        )
      ).rejects.toMatchObject({ code: 'STALE_ATTEMPT' });
      const result = registry.validateOutcome(
        manifest,
        await handler.resume(
          ctx,
          validation.checkpoint,
          {
            kind: 'job',
            id: validation.request.id,
            eventId: 'checked',
            value: kind === 'validated' ? { kind } : { kind, message: '不属于本轮工作树' },
          },
          host
        )
      );
      if (kind === 'validated') {
        expect(result).toMatchObject({ kind: 'delivered', check: 'pass' });
        expect(artifacts.get('candidate')).toEqual({ repositoryId: 'repository', commit: sha });
        expect(artifacts.get('delivery')).toMatchObject({ taskId: 'native-task' });
      } else {
        expect(result).toMatchObject({ kind: 'failed' });
        expect(artifacts.has('candidate')).toBe(false);
      }
    }
  );

  it.each(['pass', 'fail', 'missing'] as const)(
    '依据固定候选的实际手工测试结果交付（%s）',
    async (status) => {
      const { host } = harness();
      const { handler, manifest } = registry.require('ply.manual-acceptance', '2.0.0');
      if (handler.mode !== 'resumable') throw new Error('Expected resumable handler');
      const candidate = await host.artifact.publish('commit', schemaRef('repo.commit'), {
        repositoryId: 'repository',
        commit: sha,
      });
      const plan = await host.artifact.publish('plan', schemaRef('test.plan'), {
        scenarios: [
          {
            id: 'manual',
            title: '测试变更',
            scope: 'bundle',
            method: 'manual',
            repositoryIds: ['repository'],
            steps: ['核对实际开发变更'],
            expected: '行为符合预期',
            taskIds: [],
          },
        ],
      });
      const ctx = context({ inputs: { candidates: [candidate], scenarios: [plan] } });
      const form = waiting(await handler.run(ctx, host));
      const event = {
        kind: 'form' as const,
        id: form.request.id,
        eventId: 'submitted',
        value: {
          results:
            status === 'missing' ? [] : [{ scenarioId: 'manual', status, detail: '实测结果' }],
        },
      };
      const changed = await host.artifact.publish('new-commit', schemaRef('repo.commit'), {
        repositoryId: 'repository',
        commit: 'e'.repeat(40),
      });
      await expect(
        handler.resume(
          { ...ctx, inputs: { ...ctx.inputs, candidates: [changed] } },
          form.checkpoint,
          event,
          host
        )
      ).rejects.toMatchObject({ code: 'STALE_ATTEMPT' });
      const result = registry.validateOutcome(
        manifest,
        await handler.resume(ctx, form.checkpoint, event, host)
      );
      expect(result).toMatchObject({
        kind: 'delivered',
        check: status === 'pass' ? 'pass' : 'needs-work',
      });
      if (result.kind !== 'delivered') throw new Error('Expected a delivery');
      expect(await host.artifact.read(result.outputs.bundle[0])).toEqual({
        candidates: [{ repositoryId: 'repository', commit: sha }],
      });
      expect(await host.artifact.read(result.outputs.acceptance[0])).toMatchObject({
        candidate: result.outputs.bundle[0],
        scenarios: plan,
        results: [{ scenarioId: 'manual', status: status === 'missing' ? 'blocked' : status }],
      });
    }
  );
});
