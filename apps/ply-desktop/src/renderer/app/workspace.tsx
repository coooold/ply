import { Toaster } from '@ply/ui/react/primitives';
import { observer } from 'mobx-react-lite';
import { useEffect, useRef } from 'react';
import { getConversationsForTask } from '@core/features/conversations/api/browser/conversation-selectors';
import { getTaskComposition } from '@core/features/workbench/api/browser/task-composition-selectors';
import { LeftSidebar } from '@core/features/workbench/browser/sidebar/left-sidebar';
import { SidebarSpace } from '@core/features/workbench/browser/sidebar/sidebar-space';
import { SidebarToolbar } from '@core/features/workbench/browser/sidebar/sidebar-toolbar';
import { WindowScope } from '@core/features/workbench/browser/window-scope';
import type { TaskWindowTarget } from '@core/primitives/desktop-host/api/task-window';
import {
  useWorkspaceSlots,
  useWorkspaceViewParams,
} from '@core/primitives/navigation/browser/navigation-hooks';
import { useTheme } from '@core/primitives/theme/browser';
import { BrowserShortcutForwarding, KeybindingDispatcherMount } from '@renderer/lib/keybindings';
import { WorkspaceContentLayout, WorkspaceLayout } from '@renderer/lib/layout/workspace-layout';

export function Workspace({ taskWindow }: { taskWindow?: TaskWindowTarget }) {
  useTheme();
  const { WrapView, TitlebarSlot, SidebarSlot, MainPanel } = useWorkspaceSlots();
  const { params } = useWorkspaceViewParams();

  return (
    <WindowScope>
      <BrowserShortcutForwarding />
      <KeybindingDispatcherMount />
      <WrapView {...params}>
        {taskWindow && <FocusInitialConversation target={taskWindow} />}
        <WorkspaceLayout
          leftSidebar={
            taskWindow ? (
              <div className="surface-sunken flex h-full min-h-0 flex-col">
                <SidebarSpace />
                <SidebarSlot />
              </div>
            ) : (
              <LeftSidebar files={<SidebarSlot />} />
            )
          }
          bottomBar={taskWindow ? undefined : <SidebarToolbar />}
          mainContent={
            <WorkspaceContentLayout titlebarSlot={<TitlebarSlot />} mainPanel={<MainPanel />} />
          }
        />
      </WrapView>
      <Toaster />
    </WindowScope>
  );
}

// Wait for the task's persisted tabs and conversation membership; opening a tab
// earlier can either race hydration or attach a conversation from the wrong task.
const FocusInitialConversation = observer(function FocusInitialConversation({
  target: { projectId, taskId, conversationId },
}: {
  target: TaskWindowTarget;
}) {
  const focused = useRef(false);
  const task = getTaskComposition(projectId, taskId);
  const canOpen = Boolean(
    conversationId &&
    task?.isPaneHydrated &&
    getConversationsForTask(taskId)?.conversations.has(conversationId)
  );
  useEffect(() => {
    if (focused.current || !canOpen || !task || !conversationId) return;
    focused.current = true;
    task.paneLayout.open('acp-chat', { conversationId }, { preview: false });
  }, [canOpen, task, conversationId]);
  return null;
});
