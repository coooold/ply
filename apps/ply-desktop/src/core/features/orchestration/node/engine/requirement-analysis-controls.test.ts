import { deferred } from '@ply/shared/testing';
import { describe, expect, it, vi } from 'vitest';
import { createBuiltinRegistry } from '../../api/plugins/builtins';
import { AUTHORING_DRAFT } from '../../api/plugins/capabilities';
import { lockTemplate } from '../../api/plugins/graph';
import { schemaRef, type Json, type Ref, type ResumeEvent } from '../../api/plugins/protocol';
import {
  REQUIREMENT_ANALYSIS_DRAFT_KIND,
  requirementAnalysisCheckpointSchema,
} from '../../api/plugins/schemas';
import { activeWorkflowAttempt, refKey, selectedWorkflowDelivery } from '../../api/workflow-state';
import {
  REQUIREMENT_ANALYSIS_VERSION,
  requirementAnalysisManifest,
} from '../../plugins/builtin/requirements/manifest';
import {
  createWorkflowEngine,
  createWorkflowState,
  type EngineHost,
  type EnginePersistence,
  type WorkflowSnapshot,
} from './engine';

const requirementId = 'requirements-id';
const nodeId = 'requirement-analysis';
const briefRef: Ref = { ...schemaRef('requirement.brief'), id: 'brief', revision: '1' };
const draft = {
  title: '订单取消',
  markdown: '# 订单取消\n\n只支持未付款订单。',
  goals: ['可取消订单'],
  successCriteria: ['成功后状态更新'],
  outOfScope: ['已付款订单'],
  questions: [],
};

function fixture() {
  const registry = createBuiltinRegistry();
  const template = lockTemplate(registry, {
    id: 'test-requirement',
    title: '需求',
    version: '1',
    nodes: [
      {
        id: nodeId,
        type: requirementAnalysisManifest.type,
        version: REQUIREMENT_ANALYSIS_VERSION,
        scope: {},
        config: { documentInstructions: '使用定制需求结构' },
        inputs: { brief: [{ kind: 'artifact', ref: briefRef }] },
        deps: [],
      },
    ],
  });
  let snapshot: WorkflowSnapshot = {
    revision: 0,
    state: createWorkflowState(
      template,
      ['repo'],
      [
        {
          ref: briefRef,
          value: {
            title: draft.title,
            goal: draft.goals[0],
            repositories: [{ repositoryId: 'repo', baselineCommit: 'a'.repeat(40) }],
          },
        },
      ]
    ),
  };
  const persistence: EnginePersistence = {
    async load() {
      return structuredClone(snapshot);
    },
    async save(_, revision, state) {
      if (snapshot.revision !== revision) return false;
      snapshot = { revision: revision + 1, state: structuredClone(state) };
      return true;
    },
  };
  const host = {
    services: new Map([[AUTHORING_DRAFT.id, AUTHORING_DRAFT.major]]),
    start: vi.fn<EngineHost['start']>(async ({ key }) => ({ id: key })),
    recover: vi.fn<EngineHost['recover']>(async ({ key }) => ({ id: key })),
    readJob: vi.fn<EngineHost['readJob']>(async () => null),
    cancel: vi.fn<EngineHost['cancel']>(async () => {}),
  } satisfies EngineHost;
  const open = () => createWorkflowEngine({ persistence, registry, host });
  const engine = open();
  const attempt = () => {
    const active = activeWorkflowAttempt(snapshot.state, nodeId);
    if (!active?.waiting) throw new Error('没有等待中的需求分析');
    return { ...active, waiting: active.waiting };
  };
  const checkpoint = () =>
    requirementAnalysisCheckpointSchema.parse(
      snapshot.state.artifacts.find(
        ({ ref }) => refKey(ref) === refKey(attempt().waiting.checkpoint)
      )?.value
    );
  const respond = async (value: Json) => {
    const { id, waiting } = attempt();
    await engine.resumeForm(
      requirementId,
      nodeId,
      id,
      waiting.request.id,
      'form-' + waiting.request.id,
      value
    );
  };
  const complete = async (value: Json) => {
    const requestId = attempt().waiting.request.id;
    host.readJob.mockResolvedValueOnce({
      kind: 'job',
      id: requestId,
      eventId: requestId,
      value: { kind: 'draft', value },
    });
    await engine.recover(requirementId);
  };
  const stop = (intent: 'interrupt' | 'finish') => {
    const { id, waiting } = attempt();
    return engine.stopRequirementAnalysis(requirementId, nodeId, id, waiting.request.id, intent);
  };
  return {
    engine,
    open,
    host,
    attempt,
    checkpoint,
    respond,
    complete,
    stop,
    snapshot: () => snapshot,
  };
}

describe('需求分析的作业内停止控制', () => {
  it('运行及取消过程中拒绝编辑，忽略迟到结果，只取消当前作业并恢复原稿', async () => {
    const f = fixture();
    await f.engine.start(requirementId, nodeId);
    await f.complete(draft);
    const oldForm = f.attempt().waiting.request.id;
    const markdown = '# 手工补充\n\n保持手动编辑。';
    await f.respond({ kind: 'revise', markdown, feedback: '补充异常路径' });
    const running = f.attempt();
    const jobId = running.waiting.request.id;
    await expect(
      f.engine.resumeForm(requirementId, nodeId, running.id, oldForm, 'stale', {
        kind: 'save',
        markdown: '不应写入',
      })
    ).rejects.toMatchObject({ code: 'INVALID_EVENT' });
    await expect(
      f.engine.stopRequirementAnalysis(requirementId, nodeId, running.id, oldForm, 'interrupt')
    ).rejects.toMatchObject({ code: 'STALE_ATTEMPT' });

    const readEntered = deferred<void>();
    const late = deferred<ResumeEvent>();
    f.host.readJob.mockImplementationOnce(() => {
      readEntered.resolve();
      return late.promise;
    });
    const recovery = f.engine.recover(requirementId);
    await readEntered.promise;
    const cancelEntered = deferred<void>();
    const cancelled = deferred<void>();
    f.host.cancel.mockImplementationOnce(() => {
      cancelEntered.resolve();
      return cancelled.promise;
    });
    const stop = f.stop('interrupt');
    await cancelEntered.promise;
    expect(f.attempt().status).toBe('cancelling');
    await expect(
      f.engine.resumeForm(requirementId, nodeId, running.id, jobId, 'not-a-form', {
        kind: 'save',
        markdown: '# 未获准的编辑',
      })
    ).rejects.toMatchObject({ code: 'STALE_ATTEMPT' });
    late.resolve({
      kind: 'job',
      id: jobId,
      eventId: jobId,
      value: {
        kind: 'draft',
        value: {
          ...draft,
          markdown: '# 已迟到的内容',
        },
      },
    });
    await recovery;
    expect(f.attempt().status).toBe('cancelling');
    cancelled.resolve();
    await stop;

    expect(f.host.cancel).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ attemptId: running.id, nodeId }),
      [jobId]
    );
    expect(f.attempt().id).toBe(running.id);
    expect(f.checkpoint()).toMatchObject({
      suggestion: { ...draft, markdown },
      pendingFeedback: true,
      draftError: '已中断本轮生成。',
    });
    expect(
      f.snapshot().state.artifacts.filter(({ ref }) => ref.kind === REQUIREMENT_ANALYSIS_DRAFT_KIND)
    ).toHaveLength(1);
    await f.respond({ kind: 'retry' });
    expect(f.host.start.mock.calls[2][0].request).toMatchObject({
      requirementAnalysis: { previous: { markdown }, feedback: '补充异常路径' },
    });
  });

  it('中断首轮不产生假草稿，重试仍在同一节点内且以新作业派发', async () => {
    const f = fixture();
    await f.engine.start(requirementId, nodeId);
    const initial = f.attempt();
    await f.stop('interrupt');
    expect(f.attempt().waiting.request.kind).toBe('form');
    expect(f.checkpoint().suggestion).toBeUndefined();
    await f.respond({ kind: 'retry' });
    expect(f.attempt().id).toBe(initial.id);
    expect(f.attempt().waiting.request.id).not.toBe(initial.waiting.request.id);
    expect(f.host.start).toHaveBeenCalledTimes(2);
  });

  it('真正恢复停止意图后使用完整稿结束，允许编辑及开始验收但不会自动签收', async () => {
    const f = fixture();
    await f.engine.start(requirementId, nodeId);
    await f.complete(draft);
    await f.respond({ kind: 'revise', feedback: '补充异常路径' });
    const job = f.attempt().waiting.request.id;
    f.host.cancel.mockRejectedValueOnce(new Error('取消请求暂时失败'));
    await expect(f.stop('finish')).rejects.toThrow('取消请求暂时失败');
    expect(f.attempt()).toMatchObject({
      status: 'cancelling',
      requirementAnalysisStop: { requestId: job, intent: 'finish' },
    });
    await f.open().recover(requirementId);
    expect(f.checkpoint()).toMatchObject({ suggestion: draft, clarificationEnded: true });
    expect(f.checkpoint().pendingFeedback).toBeUndefined();
    expect(selectedWorkflowDelivery(f.snapshot().state, nodeId)).toBeUndefined();
    await f.respond({ kind: 'revise', feedback: '结束后不再派发' });
    expect(f.host.start).toHaveBeenCalledTimes(2);
    await f.respond({ kind: 'submit', markdown: '# 验收稿', successCriteria: ['当前标准'] });
    expect(selectedWorkflowDelivery(f.snapshot().state, nodeId)).toBeDefined();
    expect(f.snapshot().state.decisions).toEqual([]);
  });

  it('结束无法跳过尚未落地的关键回答，包括只返回新问题而没有新草稿的场景', async () => {
    const f = fixture();
    await f.engine.start(requirementId, nodeId);
    await f.complete(draft);
    await f.respond({ kind: 'revise', feedback: '补充异常路径' });
    await f.complete({ kind: 'clarification', questions: ['什么情况下允许撤销？'] });
    await f.respond({ kind: 'clarify', answers: ['用户撤单后不能恢复。'] });
    await f.stop('finish');
    expect(f.checkpoint().clarificationEnded).toBeUndefined();
    expect(f.checkpoint().pendingClarification).toBe(true);
    await f.respond({ kind: 'submit' });
    expect(selectedWorkflowDelivery(f.snapshot().state, nodeId)).toBeUndefined();
  });
});
