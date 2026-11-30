import '@tooling/vitest/desktop-styles';
import { THEME_MANIFEST } from '@ply/theme/manifest';
import { Tabs } from '@ply/ui/react/primitives';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { applyTheme } from '@core/primitives/theme/browser/apply-theme';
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
      disabled: title === '归档',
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
    const unselectedNode = unselected.element();
    const unselectedSurface = unselectedNode.firstElementChild;
    const futureSurface = page.getByRole('tab', { name: '归档' }).element().firstElementChild;
    if (!selectedSurface || !unselectedSurface || !futureSurface)
      throw new Error('找不到流程节点的背景');
    for (const surface of [selectedSurface, unselectedSurface, futureSurface]) {
      const style = getComputedStyle(surface);
      expect(style.borderTopStyle).toBe('solid');
      expect(parseFloat(style.borderTopWidth)).toBeGreaterThan(0);
      expect(parseFloat(style.borderTopLeftRadius)).toBeGreaterThan(0);
    }
    expect(selected.getBoundingClientRect().width).toBe(
      unselectedNode.getBoundingClientRect().width
    );
    expect(selectedSurface.getBoundingClientRect().width).toBeGreaterThan(
      unselectedSurface.getBoundingClientRect().width
    );
    expect(selectedSurface.getBoundingClientRect().height).toBeGreaterThan(
      unselectedSurface.getBoundingClientRect().height
    );
    const activeBackground = getComputedStyle(selectedSurface).backgroundColor;
    const idleBackground = getComputedStyle(unselectedSurface).backgroundColor;
    expect(activeBackground).toBe(idleBackground);
    expect(getComputedStyle(selectedSurface).borderTopColor).not.toBe(
      getComputedStyle(unselectedSurface).borderTopColor
    );
    await act(async () => unselected.hover());
    expect(getComputedStyle(unselectedSurface).backgroundColor).not.toBe(idleBackground);
    await act(async () => page.getByRole('tab', { name: '测试' }).hover());
    expect(getComputedStyle(selectedSurface).backgroundColor).toBe(activeBackground);

    const distanceFromRight = () =>
      viewport.getBoundingClientRect().right - selectedSurface.getBoundingClientRect().right;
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

it('uses the theme surface and emphasizes only the highlighted node’s frame', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <Tabs.Root value="analysis">
          <WorkbenchFlowDiagram
            label="流程步骤"
            selectedTabId="analysis"
            lanes={[
              [
                {
                  id: 'analysis',
                  tabId: 'analysis',
                  title: '需求分析',
                  status: '待验收',
                  tone: 'active',
                  disabled: false,
                  dependencies: [],
                },
              ],
            ]}
          />
        </Tabs.Root>
      )
    );
    const node = page.getByRole('tab', { name: '需求分析' }).element();
    const surface = node.firstElementChild;
    const content = node.lastElementChild;
    if (!surface || !content) throw new Error('找不到选中流程节点的背景或内容');
    const themeSample = container.appendChild(document.createElement('span'));
    themeSample.style.backgroundColor = 'var(--em-background)';
    themeSample.style.borderColor = 'var(--em-primary-button-background)';
    themeSample.style.color = 'var(--em-foreground)';
    const selectionValues = new Set<string>();
    for (const theme of THEME_MANIFEST) {
      applyTheme(container, theme);
      const actual = getComputedStyle(surface);
      const expected = getComputedStyle(themeSample);
      expect(actual.backgroundColor, theme.id).toBe(expected.backgroundColor);
      await expect
        .poll(() => getComputedStyle(surface).borderTopColor, { message: theme.id })
        .toBe(expected.borderTopColor);
      expect(getComputedStyle(content).color, theme.id).toBe(expected.color);
      selectionValues.add(actual.backgroundColor);
    }
    expect(selectionValues.size).toBeGreaterThan(1);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
