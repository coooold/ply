import { Clock, Settings } from 'lucide-react';
import { useWorkspaceLayoutContext } from '@core/features/workbench/contributions/browser/layout-provider';
import { useOpenModal } from '@core/manifests/browser/modal-api';
import { BoundShortcut } from '@core/primitives/keybindings/browser/shortcut';
import { WORKBENCH_BOTTOM_BAR_HEIGHT_PX } from '@core/primitives/layouts/api/workbench-layout';
import { LEFT_TOOL_WINDOWS, leftToolWindowPanelId } from './left-tool-windows';
import { SidebarFooterButton } from './sidebar-primitives';
import { SidebarSearchTrigger } from './sidebar-search-trigger';

export function SidebarToolbar() {
  const { isLeftOpen, openLeftToolWindows, toggleLeftToolWindow } = useWorkspaceLayoutContext();
  const openAutomations = useOpenModal('automationsModal');
  const openSettings = useOpenModal('settingsModal');

  return (
    <div
      className="surface-sunken flex shrink-0 items-center gap-1 bg-(--em-surface) px-3"
      style={{ height: WORKBENCH_BOTTOM_BAR_HEIGHT_PX }}
      role="group"
      aria-label="侧边栏快捷操作"
    >
      {LEFT_TOOL_WINDOWS.map(({ id, label, Icon }) => {
        const pressed = isLeftOpen && openLeftToolWindows.has(id);
        return (
          <SidebarFooterButton
            key={id}
            label={label}
            pressed={pressed}
            controls={pressed ? leftToolWindowPanelId(id) : undefined}
            onClick={() => toggleLeftToolWindow(id)}
          >
            <Icon aria-hidden="true" className="size-4" />
          </SidebarFooterButton>
        );
      })}
      <SidebarSearchTrigger />
      <SidebarFooterButton label="自动化" opensDialog onClick={() => void openAutomations()}>
        <Clock aria-hidden="true" className="size-4" />
      </SidebarFooterButton>
      <SidebarFooterButton
        label="设置"
        opensDialog
        onClick={() => void openSettings()}
        shortcut={<BoundShortcut command="app.settings" variant="keycaps" />}
      >
        <Settings aria-hidden="true" className="size-4" />
      </SidebarFooterButton>
    </div>
  );
}
