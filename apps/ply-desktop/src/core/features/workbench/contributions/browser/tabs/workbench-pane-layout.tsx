import {
  type CollisionDetection,
  DndContext,
  type DragEndEvent,
  DragOverlay,
  type DragStartEvent,
  PointerSensor,
  pointerWithin,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import { Resizable, useResizableDefaultLayout, type LayoutStorage } from '@ply/ui/react/primitives';
import { observer } from 'mobx-react-lite';
import { useState, type ReactNode } from 'react';
import { splitPanePanelId } from '@core/features/tasks/contributions/mementos';
import { PaneContent } from '@core/primitives/workbench-shell/browser/tabs/pane-content';
import { isPaneSplitDropTargetId } from '@core/primitives/workbench-shell/browser/tabs/pane-drop-target';
import { PaneLayoutProvider } from '@core/primitives/workbench-shell/browser/tabs/pane-layout-context';
import type {
  Pane,
  PaneLayoutStore,
} from '@core/primitives/workbench-shell/browser/tabs/pane-layout-store';
import { TabDragPreview } from '@core/primitives/workbench-shell/browser/tabs/tab-bar/tab-drag-preview';
import { PaneProvider } from './pane-provider';

interface PaneSlots {
  emptyState?: ReactNode;
  trailingSlot?: ReactNode;
}

interface PaneLayoutProps extends PaneSlots {
  paneLayout: PaneLayoutStore;
  storage: LayoutStorage;
}

interface ExternalDrag {
  preview: ReactNode;
  drop(overId: string): void;
}

interface WorkbenchPaneLayoutProps extends PaneLayoutProps {
  /** Keeps other drag sources (such as a terminal drawer) in the same DnD tree. */
  renderPaneArea?: (panes: ReactNode) => ReactNode;
  resolveExternalDrag?: (data: unknown) => ExternalDrag | undefined;
}

const collisionDetection: CollisionDetection = (args) => {
  const collisions = pointerWithin(args);
  const splitZones = collisions.filter((collision) =>
    isPaneSplitDropTargetId(String(collision.id))
  );
  return splitZones.length > 0 ? splitZones : collisions;
};

export function WorkbenchPaneLayout({
  paneLayout,
  storage,
  emptyState,
  trailingSlot,
  renderPaneArea,
  resolveExternalDrag,
}: WorkbenchPaneLayoutProps) {
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));
  const [dragPreview, setDragPreview] = useState<ReactNode>(null);

  const handleDragStart = (event: DragStartEvent) => {
    const external = resolveExternalDrag?.(event.active.data.current);
    setDragPreview(
      external ? external.preview : <TabDragPreview tabId={String(event.active.id)} />
    );
  };

  const handleDragEnd = (event: DragEndEvent) => {
    setDragPreview(null);
    if (!event.over) return;
    const overId = String(event.over.id);
    const external = resolveExternalDrag?.(event.active.data.current);
    if (external) {
      external.drop(overId);
      return;
    }
    paneLayout.handleDragEnd(String(event.active.id), overId);
  };

  const panes = (
    <SplitPaneLayout
      paneLayout={paneLayout}
      storage={storage}
      emptyState={emptyState}
      trailingSlot={trailingSlot}
    />
  );

  return (
    <PaneLayoutProvider paneLayout={paneLayout}>
      <DndContext
        sensors={sensors}
        collisionDetection={collisionDetection}
        onDragStart={handleDragStart}
        onDragEnd={handleDragEnd}
        onDragCancel={() => setDragPreview(null)}
      >
        {renderPaneArea ? renderPaneArea(panes) : panes}
        <DragOverlay dropAnimation={null}>{dragPreview}</DragOverlay>
      </DndContext>
    </PaneLayoutProvider>
  );
}

const SplitPane = observer(function SplitPane({
  paneLayout,
  group,
  index,
  defaultSize,
  emptyState,
  trailingSlot,
}: PaneSlots & {
  paneLayout: PaneLayoutStore;
  group: Pane;
  index: number;
  defaultSize: string;
}) {
  const canSplit = group.pane.resolvedTabs.length >= 2 && paneLayout.canInsertPane;
  return (
    <>
      {index > 0 && <Resizable.Handle />}
      <Resizable.Panel
        id={splitPanePanelId(group.paneId)}
        defaultSize={defaultSize}
        minSize="200px"
        onPointerDown={() => paneLayout.setActiveGroup(group.paneId)}
      >
        <PaneProvider group={group} canSplit={canSplit} splitPane={() => paneLayout.splitRight()}>
          <PaneContent emptyState={emptyState} trailingSlot={trailingSlot} />
        </PaneProvider>
      </Resizable.Panel>
    </>
  );
});

/** Renders side-by-side panes with shared tab chrome and persistent split sizes. */
const SplitPaneLayout = observer(function SplitPaneLayout({
  paneLayout,
  storage,
  emptyState,
  trailingSlot,
}: PaneLayoutProps) {
  // Preserve the existing storage key. Panel IDs include their pane-group ID,
  // so a fresh split starts with defaults instead of reading a destroyed split.
  const panelIds = paneLayout.groups.map((group) => splitPanePanelId(group.paneId));
  const { defaultLayout, onLayoutChanged } = useResizableDefaultLayout({
    id: 'task-main-split',
    panelIds,
    storage,
  });
  const evenSharePct = Math.floor(100 / paneLayout.groups.length);

  return (
    <Resizable.Group
      orientation="horizontal"
      id="task-main-split"
      defaultLayout={defaultLayout}
      onLayoutChanged={onLayoutChanged}
    >
      {paneLayout.groups.map((group, index) => (
        <SplitPane
          key={group.paneId}
          paneLayout={paneLayout}
          group={group}
          index={index}
          defaultSize={`${defaultLayout?.[splitPanePanelId(group.paneId)] ?? evenSharePct}%`}
          emptyState={emptyState}
          trailingSlot={trailingSlot}
        />
      ))}
    </Resizable.Group>
  );
});
