import { Tabs } from '@ply/ui/react/primitives';
import { useId, useLayoutEffect, useRef } from 'react';
import {
  flowNodeFocusInset,
  flowNodeHeight,
  flowNodeWidth,
  layoutFlowDiagram,
} from './workbench-flow-diagram-layout';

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
  const selected = nodes.find(({ node }) => node.tabId === selectedTabId && !node.disabled);
  const selectedX = selected?.x;
  const selectedY = selected?.y;
  useLayoutEffect(() => {
    const viewport = scroller.current;
    if (!viewport || selectedX === undefined || selectedY === undefined) return;
    const canvas = viewport.firstElementChild;
    if (!(canvas instanceof HTMLElement)) return;
    const reveal = (width: number, height: number) => {
      const left = canvas.offsetLeft + selectedX - flowNodeFocusInset;
      const right = canvas.offsetLeft + selectedX + flowNodeWidth + flowNodeFocusInset;
      const top = canvas.offsetTop + selectedY - flowNodeFocusInset;
      const bottom = canvas.offsetTop + selectedY + flowNodeHeight + flowNodeFocusInset;
      if (left < viewport.scrollLeft) {
        viewport.scrollLeft = left;
      } else if (right > viewport.scrollLeft + width) {
        viewport.scrollLeft = right - width;
      }
      if (top < viewport.scrollTop) {
        viewport.scrollTop = top;
      } else if (bottom > viewport.scrollTop + height) {
        viewport.scrollTop = bottom - height;
      }
    };
    let viewportWidth = viewport.clientWidth;
    let viewportHeight = viewport.clientHeight;
    reveal(viewportWidth, viewportHeight);
    const resize = new ResizeObserver(() => {
      const { clientWidth, clientHeight } = viewport;
      if (viewportWidth === clientWidth && viewportHeight === clientHeight) return;
      viewportWidth = clientWidth;
      viewportHeight = clientHeight;
      reveal(clientWidth, clientHeight);
    });
    resize.observe(viewport);
    return () => resize.disconnect();
  }, [selectedX, selectedY]);

  return (
    <div ref={scroller} className="relative flex min-h-0 max-w-full min-w-0 overflow-auto py-1">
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
              borderWidth: 0,
              padding: 0,
              // Draw keyboard focus on the visible frame, not the fixed tab bounds.
              boxShadow: 'none',
              // Keep nodes attached to their SVG edges when the graph is expanded.
              transition: 'none',
            },
          };
          const content = (
            <>
              <span
                aria-hidden="true"
                className="absolute inset-0 rounded-md border border-border bg-background group-focus-visible/flow-node:outline-2 group-focus-visible/flow-node:-outline-offset-2 group-focus-visible/flow-node:outline-ring group-aria-selected/flow-node:-inset-0.5 group-aria-selected/flow-node:border-primary group-aria-[selected=false]/flow-node:group-hover/flow-node:bg-background-secondary motion-safe:transition-[inset,border-color] motion-safe:duration-150 motion-safe:ease-out"
              />
              <span
                className={
                  'relative flex size-full min-w-0 flex-col items-center justify-center gap-0.5 px-1 text-center text-xs ' +
                  (node.disabled ? 'text-foreground-muted' : 'text-foreground')
                }
              >
                <span className="w-full truncate font-medium">{node.title}</span>
                <span className="flex max-w-full items-center gap-1 text-tiny text-foreground-muted">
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
            </>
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
            <Tabs.Tab
              key={node.tabId}
              value={node.tabId}
              className="group/flow-node aria-selected:z-10"
              {...props}
            >
              {content}
            </Tabs.Tab>
          );
        })}
      </Tabs.List>
    </div>
  );
}
