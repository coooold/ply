import '@tooling/vitest/desktop-styles';
import { Tabs } from '@ply/ui/react/primitives';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { WorkbenchFlowDiagram, type WorkflowDiagramNode } from './workbench-flow-diagram';

it('centers the whole diagram when it fits and keeps narrow diagrams scrollable from the start', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  const lanes: WorkflowDiagramNode[][] = ['分析', '设计', '测试', '归档'].map((title, index) => [
    {
      id: String(index),
      tabId: 'step-' + index,
      title,
      status: '已完成',
      tone: 'success',
      disabled: false,
      dependencies: index > 0 ? [String(index - 1)] : [],
    },
  ]);
  try {
    container.style.width = '520px';
    await act(async () =>
      root.render(
        <Tabs.Root value="step-2">
          <WorkbenchFlowDiagram label="流程步骤" lanes={lanes} selectedTabId="step-2" />
        </Tabs.Root>
      )
    );
    const selected = container.querySelector<HTMLButtonElement>(
      '[role="tab"][aria-selected="true"]'
    );
    const diagram = selected?.parentElement;
    const viewport = diagram?.parentElement;
    if (!selected || !diagram || !viewport) throw new Error('找不到流程图或滚动容器');
    const center = (element: HTMLElement) => {
      const { left, right } = element.getBoundingClientRect();
      return (left + right) / 2;
    };
    expect(center(diagram)).toBeCloseTo(center(viewport), 0);
    expect(viewport.scrollWidth).toBe(viewport.clientWidth);

    const selectedSurface = selected.firstElementChild;
    const unselected = page.getByRole('tab', { name: '设计' });
    const unselectedSurface = unselected.element().firstElementChild;
    if (!selectedSurface || !unselectedSurface) throw new Error('找不到流程节点的背景');
    const activeBackground = getComputedStyle(selectedSurface).backgroundColor;
    const idleBackground = getComputedStyle(unselectedSurface).backgroundColor;
    expect(activeBackground).not.toBe(idleBackground);
    await act(async () => unselected.hover());
    expect(getComputedStyle(unselectedSurface).backgroundColor).not.toBe(idleBackground);
    await act(async () => page.getByRole('tab', { name: '测试' }).hover());
    expect(getComputedStyle(selectedSurface).backgroundColor).toBe(activeBackground);

    const distanceFromRight = () =>
      viewport.getBoundingClientRect().right - selected.getBoundingClientRect().right;
    container.style.width = '190px';
    await expect.poll(distanceFromRight).toBeGreaterThanOrEqual(0);
    expect(viewport.scrollLeft).toBeGreaterThan(0);

    const previousScrollLeft = viewport.scrollLeft;
    container.style.width = '110px';
    await expect.poll(distanceFromRight).toBeGreaterThanOrEqual(0);
    expect(viewport.scrollLeft).toBeGreaterThan(previousScrollLeft);

    viewport.scrollLeft = 0;
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    expect(viewport.scrollLeft).toBe(0);
    expect(diagram.getBoundingClientRect().left).toBeCloseTo(
      viewport.getBoundingClientRect().left,
      0
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
