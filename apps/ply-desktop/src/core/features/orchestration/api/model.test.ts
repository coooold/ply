import { describe, expect, it } from 'vitest';
import { createDefaultState, createPlan, isReady, validateState } from './model';

function planFixture() {
  const state = createDefaultState();
  const plan = createPlan(state, {
    id: 'p1',
    taskId: 't1',
    templateId: 'idea',
    title: '快捷搜索',
    requirement: '支持键盘触发搜索',
  });
  state.plans.push(plan);
  return { state, plan };
}

describe('项目编排', () => {
  it('提供三个研发场景、六种默认角色，并为任务冻结提示词及前置条件', () => {
    const { state, plan } = planFixture();
    expect(state.templates.map((t) => t.id)).toEqual(
      expect.arrayContaining(['idea', 'document', 'bug'])
    );
    expect(state.roles).toHaveLength(6);
    const original = structuredClone(plan.nodes);
    state.roles[0].prompt = '新的项目提示词';
    state.templates[0].steps[0].title = '下一版标题';
    expect(plan.nodes).toEqual(original);
    expect(validateState(state)).toEqual(state);
  });

  it('项目默认 Codex/Sol 6.2/medium，角色可以覆盖项目，新计划快照不随设置变化', () => {
    const { state, plan } = planFixture();
    const expected = {
      provider: 'codex',
      model: { key: 'model', value: 'gpt-6.2-sol' },
      effort: { key: 'reasoning_effort', value: 'medium' },
    };
    expect(plan.nodes.every((n) => JSON.stringify(n.execution) === JSON.stringify(expected))).toBe(
      true
    );
    state.execution = { provider: 'claude', model: { key: 'model', value: 'sonnet' } };
    state.roles[0].execution = { provider: 'codex', model: { key: 'model', value: 'other' } };
    const next = createPlan(state, {
      id: 'p2',
      taskId: 't2',
      title: 'new',
      requirement: 'new',
      templateId: 'idea',
    });
    expect(next.nodes[0].execution).toEqual(state.roles[0].execution);
    expect(next.nodes[1].execution).toEqual(state.execution);
    expect(plan.nodes[0].execution).toEqual(expected);
    expect(
      validateState({ version: 1, plans: [], roles: state.roles, templates: state.templates })
        .execution
    ).toEqual(expected);
  });
  it('提交后等待执行；汇合节点等待所有上游成功', () => {
    const { plan } = planFixture();
    const first = plan.nodes[0];
    expect(first.status).toBe('pending');
    expect(isReady(plan, first)).toBe(true);
    const join = plan.nodes.find((n) => n.deps.length === 2)!;
    const predecessors = plan.nodes.filter((n) => join.deps.includes(n.id));
    predecessors[0].status = 'completed';
    predecessors[1].status = 'failed';
    expect(isReady(plan, join)).toBe(false);
    predecessors[1].status = 'completed';
    expect(isReady(plan, join)).toBe(true);
  });

  it('拒绝循环编排和无效的角色引用', () => {
    const { state } = planFixture();
    const first = state.templates[0].steps[0];
    first.deps = [first.id];
    expect(() => validateState(state)).toThrow();
    first.deps = [];
    first.roleId = 'nonexistent';
    expect(() => validateState(state)).toThrow();
  });

  it.each([true, false])('同工作树跨计划互斥，不阻止独立工作树：write=%s', (write) => {
    const { state, plan } = planFixture();
    const writer = plan.nodes.find((n) => n.write === write)!;
    for (const n of plan.nodes.slice(0, plan.nodes.indexOf(writer))) n.status = 'completed';
    writer.status = 'running';
    writer.attemptId = 'attempt-a';
    const other = structuredClone(plan);
    other.id = 'p2';
    const second = other.nodes.find((n) => n.write === write)!;
    second.attemptId = 'attempt-b';
    state.plans.push(other);
    expect(() => validateState(state)).toThrow();
    other.taskId = 't2';
    expect(() => validateState(state)).not.toThrow();
  });
});
