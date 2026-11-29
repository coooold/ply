import { type ReactNode } from 'react';
import { SidebarRecoveryControls } from '@core/features/workbench/browser/sidebar-recovery-controls';
import { WindowControls } from '@core/features/workbench/browser/window-controls';
import { useWorkspaceLayoutContext } from '@core/features/workbench/contributions/browser/layout-provider';
import { detectPlatformContext } from '@core/primitives/keybindings/api';
import { cn } from '@core/primitives/styling/browser/cn';

const platform = detectPlatformContext().os;
const isMac = platform === 'mac';
const isLinux = platform === 'linux';

export function Titlebar({
  leftSlot,
  rightSlot,
  borderless = false,
}: {
  leftSlot?: ReactNode;
  rightSlot?: ReactNode;
  borderless?: boolean;
}) {
  const { toggleLeftSidebar, isLeftOpen } = useWorkspaceLayoutContext();
  return (
    <header
      className={cn(
        'flex h-10 shrink-0 items-center bg-background-secondary [-webkit-app-region:drag]',
        !borderless && 'border-b border-border',
        // macOS traffic lights sit at the top-left, so clear room only there.
        !isLeftOpen && isMac && 'pl-18',
        // Linux draws its own controls flush to the right corner (no native
        // frame); everywhere else keep the normal right padding.
        isLinux ? 'pr-0' : 'pr-2'
      )}
    >
      <div className="pointer-events-auto flex min-w-0 flex-1 items-center gap-1">
        <div className="flex w-full items-center justify-between">
          <div
            className={cn(
              'flex items-center justify-start [-webkit-app-region:no-drag]',
              borderless && 'min-w-0'
            )}
          >
            {!isLeftOpen && <SidebarRecoveryControls onShowSidebar={toggleLeftSidebar} />}
            {leftSlot}
          </div>
          <div
            className={cn(
              'flex items-center justify-end gap-1 [-webkit-app-region:no-drag]',
              borderless && 'shrink-0'
            )}
          >
            {rightSlot}
          </div>
        </div>
      </div>
      {isLinux && <WindowControls />}
    </header>
  );
}
