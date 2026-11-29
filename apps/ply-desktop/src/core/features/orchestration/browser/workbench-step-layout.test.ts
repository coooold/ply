import { describe, expect, it } from 'vitest';
import { createDefaultTemplate } from '../api/plugins/builtins';
import type { TemplateNode } from '../api/plugins/graph';
import { createSimpleTemplate } from '../api/plugins/simple-workflow';
import {
  dependencyLanes,
  layoutWorkbenchSteps,
  workflowDependencies,
} from './workbench-step-layout';

const node = (id: string, properties?: Partial<TemplateNode>): TemplateNode => ({
  id,
  type: 'custom.step',
  version: '1',
  config: {},
  scope: {},
  deps: [],
  inputs: {},
  ...properties,
});
const consumes = (nodeId: string) => ({
  data: [{ kind: 'output' as const, nodeId, port: 'data' }],
});

describe('workflow dependency lanes', () => {
  it('orders mixed dependencies and groups independent steps even if the template is shuffled', () => {
    const lanes = dependencyLanes(
      [
        node('merge', {
          deps: [{ nodeId: 'b', gate: 'accepted' }],
          inputs: consumes('a'),
        }),
        node('b', { inputs: consumes('root') }),
        node('a', { deps: [{ nodeId: 'root', gate: 'checked' }] }),
        node('root'),
      ],
      (entry) => workflowDependencies(entry).keys()
    );
    expect(lanes.map((row) => row.map(({ id }) => id))).toEqual([['root'], ['b', 'a'], ['merge']]);
  });

  it('keeps explicit gate labels when the node also consumes that dependency', () => {
    expect([
      ...workflowDependencies(
        node('consumer', {
          deps: [{ nodeId: 'producer', gate: 'accepted' }],
          inputs: consumes('producer'),
        })
      ),
    ]).toEqual([['producer', 'accepted']]);
  });

  it('places planned steps after the actual development plan', () => {
    const { lanes } = layoutWorkbenchSteps(createDefaultTemplate().nodes.reverse());
    expect(
      lanes.map((row) => row.map((step) => (step.kind === 'node' ? step.id : step.title)))
    ).toEqual([
      ['requirements'],
      ['technical-design'],
      ['test-design'],
      ['development-plan'],
      ['开发'],
      ['需求级代码审查'],
      ['人工测试验收'],
      ['归档'],
    ]);
  });

  it('groups generated repository operations under development without exposing internal edges as prerequisites', () => {
    const task = node('task', {
      type: 'ply.repo-task',
      scope: { milestoneId: 'm1' },
      deps: [{ nodeId: 'development-plan', gate: 'accepted' }],
    });
    const gate = node('gate', {
      type: 'ply.milestone-gate',
      scope: { milestoneId: 'm1' },
      inputs: consumes('task'),
    });
    const review = node('review', {
      type: 'ply.candidate-review',
      deps: [{ nodeId: 'gate', gate: 'accepted' }],
    });

    const { lanes, development } = layoutWorkbenchSteps([
      review,
      gate,
      task,
      ...createDefaultTemplate().nodes,
    ]);
    expect(development).toEqual([gate, task]);
    const [develop] = lanes[4];
    expect(develop).toMatchObject({
      kind: 'development',
      dependencies: ['development-plan'],
    });
    expect(lanes[5]).toMatchObject([
      {
        kind: 'node',
        dependencies: [develop.id],
        node: review,
      },
    ]);
  });
});

it('keeps generated stage-tab identities stable between the plan preview and the actual graph', () => {
  const template = createDefaultTemplate();
  const planned = layoutWorkbenchSteps(template.nodes).lanes.flat();
  const materialized = layoutWorkbenchSteps([
    ...template.nodes,
    node('arbitrary-archive-node-id', {
      type: 'ply.archive',
      deps: [{ nodeId: 'development-plan', gate: 'checked' }],
    }),
    node('another-archive-node', { type: 'ply.archive' }),
  ]).lanes.flat();
  const placeholder = planned.find((step) => step.kind === 'planned' && step.title === '归档');
  const actual = materialized.find(({ id }) => id === 'arbitrary-archive-node-id');
  expect(actual?.tabId).toBe(placeholder?.tabId);
  expect(actual?.id).not.toBe(placeholder?.id);
  expect(new Set(materialized.map(({ tabId }) => tabId)).size).toBe(materialized.length);
});

it('only projects development, test and archive for a simple workflow', () => {
  const template = createSimpleTemplate();
  const { lanes, development } = layoutWorkbenchSteps(template.nodes, template.workflow);
  expect(development.map(({ id }) => id)).toEqual(['develop']);
  expect(
    lanes.map((row) => row.map((step) => (step.kind === 'node' ? step.id : step.title)))
  ).toEqual([['开发'], ['test'], ['archive']]);
});
