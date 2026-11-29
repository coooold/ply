import { Tabs } from '@ply/ui/react/primitives';
import { useId, useLayoutEffect, useRef } from 'react';
import { flowNodeHeight, flowNodeWidth, layoutFlowDiagram } from './workbench-flow-diagram-layout';

export type WorkflowDiagramNode = {
  id: string;
  tabId: string;
  title: string;
  status: string;
  tone: 'neutral' | 'active' | 'success' | 'warning' | 'error';
  disabled: boolean;
  dependencies: readonly string[];
};

const statusDot: Record<WorkflowDiagramNode['tone'], string> = {
  neutral: 'bg-foreground-muted',
  active: 'bg-foreground-info',
  success: 'bg-foreground-success',
  warning: 'bg-foreground-warning',
  error: 'bg-foreground-error',
};

export function WorkbenchFlowDiagram({
  label,
  lanes,
  selectedTabId,
}: {
  label: string;
  lanes: readonly (readonly WorkflowDiagramNode[])[];
  selectedTabId?: string;
}) {
  const id = useId();
  const scroller = useRef<HTMLDivElement>(null);
  const { width, height, nodes, edges } = layoutFlowDiagram(lanes);
  const selectedX = nodes.find(({ node }) => node.tabId === selectedTabId && !node.disabled)?.x;
  useLayoutEffect(() => {
    const viewport = scroller.current;
    if (!viewport || selectedX === undefined) return;
    const left = selectedX - 3;
    const right = selectedX + flowNodeWidth + 3;
    function reveal(viewport: HTMLDivElement, width: number) {
      if (left < viewport.scrollLeft) {
        viewport.scrollLeft = left;
      } else if (right > viewport.scrollLeft + width) {
        viewport.scrollLeft = right - width;
      }
    }
    let viewportWidth = viewport.clientWidth;
    reveal(viewport, viewportWidth);
    const resize = new ResizeObserver(() => {
      const width = viewport.clientWidth;
      if (viewportWidth === width) return;
      viewportWidth = width;
      reveal(viewport, width);
    });
    resize.observe(viewport);
    return () => resize.disconnect();
  }, [selectedX]);

  return (
    <div ref={scroller} className="flex max-w-full min-w-0 overflow-x-auto py-1">
      <Tabs.List
        aria-label={label}
        activateOnFocus
        className="relative mx-auto shrink-0"
        style={{ width, height }}
      >
        <svg
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 text-foreground-muted"
          width={width}
          height={height}
          fill="none"
        >
          <defs>
            <marker
              id={id}
              viewBox="0 0 6 6"
              markerWidth="4"
              markerHeight="4"
              refX="6"
              refY="3"
              orient="auto"
            >
              <path d="M 0 0 L 6 3 L 0 6 Z" fill="currentColor" />
            </marker>
          </defs>
          {edges.map(({ source, target, path }) => (
            <path
              key={JSON.stringify([source, target])}
              d={path}
              stroke="currentColor"
              strokeLinecap="round"
              markerEnd={`url(#${id})`}
            />
          ))}
        </svg>
        {nodes.map(({ node, x, y }, index) => {
          const statusId = `${id}-status-${index}`;
          const props = {
            'aria-label': node.title,
            'aria-describedby': statusId,
            title: node.title + '：' + node.status,
            style: {
              position: 'absolute' as const,
              left: x,
              top: y,
              width: flowNodeWidth,
              height: flowNodeHeight,
              padding: 0,
              // Keep nodes attached to their SVG edges when the graph is expanded.
              transition: 'none',
            },
          };
          const content = (
            <span
              className={
                'flex size-full min-w-0 flex-col items-center justify-center gap-0.5 rounded-md px-0.5 text-center text-xs ' +
                (node.disabled
                  ? 'text-foreground-muted'
                  : 'bg-background-secondary text-foreground group-aria-selected/flow-node:bg-background-info group-aria-[selected=false]/flow-node:group-hover/flow-node:bg-background-secondary-2')
              }
            >
              <span className="w-full truncate group-aria-selected/flow-node:font-semibold">
                {node.title}
              </span>
              <span className="flex max-w-full items-center gap-1 text-foreground-muted group-aria-selected/flow-node:text-foreground">
                <span
                  aria-hidden="true"
                  className={
                    'size-1.5 shrink-0 rounded-full ' +
                    (node.disabled ? 'bg-foreground-passive' : statusDot[node.tone])
                  }
                />
                <span id={statusId} className="truncate">
                  {node.status}
                </span>
              </span>
            </span>
          );
          // The shared Tabs primitive permits disabled tabs to receive composite focus.
          // Future nodes are visible to assistive technology but not keyboard destinations.
          return node.disabled ? (
            <button
              key={node.tabId}
              type="button"
              role="tab"
              aria-selected={false}
              disabled
              {...props}
            >
              {content}
            </button>
          ) : (
            <Tabs.Tab key={node.tabId} value={node.tabId} className="group/flow-node" {...props}>
              {content}
            </Tabs.Tab>
          );
        })}
      </Tabs.List>
    </div>
  );
}
