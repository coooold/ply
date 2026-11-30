import { describe, expect, it } from 'vitest';
import { createDefaultTemplate } from '../api/plugins/builtins';
import { layoutFlowDiagram } from './workbench-flow-diagram-layout';
import { layoutWorkbenchSteps } from './workbench-step-layout';

const step = (id: string, ...dependencies: string[]) => ({ id, dependencies });

describe('layoutFlowDiagram', () => {
  it('keeps the full built-in flow on a compact row and drops redundant edges', () => {
    const { lanes } = layoutWorkbenchSteps(createDefaultTemplate().nodes);
    const { nodes, edges, width, height } = layoutFlowDiagram(lanes);
    expect(nodes).toHaveLength(8);
    expect(new Set(nodes.map(({ y }) => y)).size).toBe(1);
    expect(width).toBeLessThanOrEqual(864);
    expect(height).toBeLessThanOrEqual(54);
    expect(edges.map(({ source, target }) => [source, target])).toEqual(
      nodes.slice(1).map(({ node }, index) => [nodes[index].node.id, node.id])
    );
  });

  it('links fan-outs and merges without inventing links between independent nodes', () => {
    const { nodes, edges } = layoutFlowDiagram([
      [step('requirements'), step('unrelated')],
      [step('desktop', 'requirements'), step('server', 'requirements')],
      [step('testing', 'desktop', 'server')],
    ]);
    expect(nodes.find(({ node }) => node.id === 'desktop')?.y).toBeLessThan(
      nodes.find(({ node }) => node.id === 'server')?.y ?? 0
    );
    expect(edges.map(({ source, target }) => [source, target])).toEqual([
      ['requirements', 'desktop'],
      ['requirements', 'server'],
      ['desktop', 'testing'],
      ['server', 'testing'],
    ]);
  });

  it('routes a non-redundant skip edge outside unrelated columns', () => {
    const { nodes, edges } = layoutFlowDiagram([
      [step('intake'), step('separate')],
      [step('design', 'intake')],
      [step('review', 'separate', 'design')],
    ]);
    const longEdge = edges.find(({ source }) => source === 'separate');
    expect(longEdge?.target).toBe('review');
    expect(longEdge?.path).toContain(' V 5 H ');
    expect(Math.min(...nodes.map(({ y }) => y))).toBeGreaterThan(5);
  });
});
