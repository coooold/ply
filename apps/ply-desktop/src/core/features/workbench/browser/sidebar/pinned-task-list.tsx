import { MicroLabel } from '@ply/ui/react/primitives';
import { observer } from 'mobx-react-lite';
import { getSidebarStore } from '@core/features/workbench/contributions/browser/app-stores';
import { SidebarGroup, SidebarMenu } from './sidebar-primitives';
import { SidebarTaskItem } from './task-item';

export const SidebarPinnedTaskList = observer(function SidebarPinnedTaskList() {
  const entries = getSidebarStore().pinnedSidebarEntries;
  if (entries.length === 0) return null;

  return (
    <SidebarGroup className="mb-1 flex max-h-1/2 shrink-0 flex-col overflow-y-auto">
      <div className="flex h-7 shrink-0 items-center px-3">
        <MicroLabel className="font-medium text-foreground-tertiary-passive">已置顶</MicroLabel>
      </div>
      <SidebarMenu className="px-2 pb-1">
        {entries.map(({ projectId, taskId }) => (
          <SidebarTaskItem
            key={`${projectId}:${taskId}`}
            projectId={projectId}
            taskId={taskId}
            rowVariant="pinned"
          />
        ))}
      </SidebarMenu>
    </SidebarGroup>
  );
});
