import { Resizable, useCollapsiblePanelBinding } from '@ply/ui/react/primitives';
import { observer } from 'mobx-react-lite';
import { useMemo } from 'react';
import { taskPanelLayoutsMemento } from '@core/features/tasks/contributions/mementos';
import { isTerminalDrawerDragData } from '@core/features/terminals/api/browser/task-terminal/terminal-drag';
import { TerminalsPanel } from '@core/features/terminals/contributions/browser/task-terminal/terminal-panel';
import { useTaskComposition } from '@core/features/workbench/api/browser/task-composition-context';
import { WorkbenchPaneLayout } from '@core/features/workbench/contributions/browser/tabs/workbench-pane-layout';
import { createLayoutStorage } from '@core/primitives/mementos/browser';
import { NewConversationTabButton } from '../new-conversation-tab-button';
import { PaneEmptyState } from '../pane-empty-state';

// Drag-to-close threshold for the bottom drawer, in percent of the column.
// Below ~10% only the drawer tab bar and a row or two of terminal remain
// visible, so a drag settling there reads as intent to close rather than a
// resize. Deliberately under the drawer's old 15% resize floor, so every
// height the previous UI could persist stays a plain restore, never a close.
const TERMINAL_DRAWER_CLOSE_THRESHOLD = 10;

export const TaskMainColumn = observer(function TaskMainColumn() {
  const taskView = useTaskComposition();
  const { paneLayout } = taskView;
  // One storage facade per composition. TaskMainColumn renders below the task
  // view's space.isHydrated gate, so synchronous reads are safe by contract.
  const layoutStorage = useMemo(
    () => createLayoutStorage(taskView.space, taskPanelLayoutsMemento),
    [taskView.space]
  );
  const isDrawerOpen = taskView.isTerminalDrawerOpen;
  const drawerBinding = useCollapsiblePanelBinding({
    storageKey: 'task-main-vertical',
    storage: layoutStorage,
    panelIds: ['task-main-content', 'task-terminal-drawer'],
    collapsiblePanelId: 'task-terminal-drawer',
    orientation: 'vertical',
    open: isDrawerOpen,
    onCloseRequest: () => taskView.chrome.commands.closeTerminalDrawer(),
    closeThreshold: TERMINAL_DRAWER_CLOSE_THRESHOLD,
  });

  return (
    <WorkbenchPaneLayout
      paneLayout={paneLayout}
      storage={layoutStorage}
      emptyState={<PaneEmptyState />}
      trailingSlot={<NewConversationTabButton />}
      resolveExternalDrag={(data) => {
        if (!isTerminalDrawerDragData(data)) return;
        return {
          preview: <TerminalDragPreview label={data.label} />,
          drop(overId) {
            const destination = paneLayout.materializeDropDestination(overId);
            if (!destination) return;
            paneLayout.setActiveGroup(destination.paneId);
            paneLayout.open(
              'terminal',
              { terminalId: data.terminalId },
              { target: { paneId: destination.paneId } }
            );
          },
        };
      }}
      renderPaneArea={(panes) => (
        <Resizable.Group id="task-main-vertical" {...drawerBinding.groupProps}>
          <Resizable.Panel id="task-main-content" minSize="30%">
            {panes}
          </Resizable.Panel>
          {/* Closed = panel AND handle unmounted. Terminal content survives because
              each PTY session's xterm DOM is reparented to the off-screen host. */}
          {isDrawerOpen && (
            <>
              <Resizable.Handle />
              <Resizable.Panel
                {...drawerBinding.collapsiblePanelProps}
                defaultSize={drawerBinding.collapsiblePanelProps.defaultSize ?? '25%'}
              >
                <TerminalsPanel />
              </Resizable.Panel>
            </>
          )}
        </Resizable.Group>
      )}
    />
  );
});

function TerminalDragPreview({ label }: { label: string }) {
  return (
    <div className="surface-paper flex cursor-grabbing items-center gap-1.5 rounded-md border border-border bg-(--em-surface) px-2 py-1 text-sm opacity-80 shadow-lg">
      <span className="max-w-[200px] truncate">{label}</span>
    </div>
  );
}
