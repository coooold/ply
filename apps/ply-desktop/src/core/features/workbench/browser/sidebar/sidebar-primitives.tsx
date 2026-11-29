import { Tooltip } from '@ply/ui/react/primitives';
import * as React from 'react';
import { cn } from '@core/primitives/styling/browser/cn';

export const SidebarGroup = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
  ({ className, ...props }, ref) => (
    <div ref={ref} className={cn('mb-6 grid', className)} {...props} />
  )
);
SidebarGroup.displayName = 'SidebarGroup';

export const SidebarMenu = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
  ({ className, ...props }, ref) => <div ref={ref} className={cn('', className)} {...props} />
);
SidebarMenu.displayName = 'SidebarMenu';

export const SidebarItemMiniButton = React.forwardRef<
  HTMLButtonElement,
  React.ButtonHTMLAttributes<HTMLButtonElement>
>(({ className, ...props }, ref) => (
  <button
    ref={ref}
    className={cn(
      'w-6 h-6 flex items-center justify-center text-foreground-tertiary-muted hover:text-foreground-tertiary rounded-md hover:bg-background-tertiary-2 group-data-[active=true]/row:hover:bg-background-tertiary-3',
      className
    )}
    onMouseDown={(e) => e.preventDefault()}
    onPointerDown={(e) => e.stopPropagation()}
    {...props}
  />
));
SidebarItemMiniButton.displayName = 'SidebarItemMiniButton';

const sidebarMenuItemClass =
  'flex w-full font-normal h-8 text-foreground-tertiary-muted rounded-lg items-center hover:bg-background-tertiary-1 hover:text-foreground-tertiary gap-2 px-3 py-2 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 data-[active=true]:bg-background-tertiary-2 data-[active=true]:text-foreground-tertiary';

interface SidebarMenuButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  isActive?: boolean;
}
export const SidebarMenuButton = React.forwardRef<HTMLButtonElement, SidebarMenuButtonProps>(
  ({ className, isActive, ...props }, ref) => (
    <button
      ref={ref}
      data-slot="button"
      data-active={isActive || undefined}
      className={cn(sidebarMenuItemClass, className)}
      onMouseDown={(e) => e.preventDefault()}
      {...props}
    />
  )
);

export function SidebarFooterButton({
  children,
  controls,
  isActive,
  label,
  onClick,
  opensDialog,
  pressed,
  shortcut,
}: {
  children: React.ReactNode;
  controls?: string;
  isActive?: boolean;
  label: string;
  onClick: () => void;
  opensDialog?: boolean;
  pressed?: boolean;
  shortcut?: React.ReactNode;
}) {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger
        render={
          <SidebarMenuButton
            type="button"
            aria-label={label}
            aria-controls={controls}
            aria-haspopup={opensDialog ? 'dialog' : undefined}
            aria-current={isActive ? 'page' : undefined}
            aria-pressed={pressed}
            isActive={pressed ?? isActive}
            onClick={onClick}
            className="h-8 min-w-0 max-w-8 flex-1 justify-center p-0"
          >
            {children}
          </SidebarMenuButton>
        }
      />
      <Tooltip.Content>
        {label}
        {shortcut}
      </Tooltip.Content>
    </Tooltip.Root>
  );
}

// Sidebar row labels use this as the named voice-control target. Primary
// activation is handled by the parent row's click handler via bubbling.
export const SidebarMenuAction = React.forwardRef<
  HTMLButtonElement,
  React.ButtonHTMLAttributes<HTMLButtonElement>
>(({ className, ...props }, ref) => (
  <button
    ref={ref}
    type="button"
    className={cn(
      'flex min-w-0 flex-1 items-center self-stretch rounded-md text-left text-inherit outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2',
      className
    )}
    onMouseDown={(e) => e.preventDefault()}
    {...props}
  />
));
SidebarMenuAction.displayName = 'SidebarMenuAction';

interface SidebarMenuRowProps extends React.HTMLAttributes<HTMLDivElement> {
  isActive?: boolean;
}
export const SidebarMenuRow = React.forwardRef<HTMLDivElement, SidebarMenuRowProps>(
  ({ className, isActive, ...props }, ref) => (
    <div
      ref={ref}
      data-active={isActive || undefined}
      className={cn(sidebarMenuItemClass, className)}
      {...props}
    />
  )
);
