import { menuItemBase } from '@ply/ui/styles/recipes/menu-item';
import { Download, FolderOpen, type LucideIcon } from 'lucide-react';
import { motion } from 'motion/react';
import { Fragment } from 'react';
import { BorderlessTitlebar } from '@core/features/workbench/contributions/browser/BorderlessTitlebar';
import { useWorkspaceLayoutContext } from '@core/features/workbench/contributions/browser/layout-provider';
import { homeViewDef } from '@core/features/workbench/contributions/views';
import { useOpenModal } from '@core/manifests/browser/modal-api';
import { PlyShimmerLogo } from '@core/primitives/app-identity/browser/ply-shimmer-logo';
import { Shortcut } from '@core/primitives/keybindings/browser/shortcut';
import { useArrowKeyNavigation } from '@core/primitives/react-hooks/browser/use-arrow-key-navigation';
import { cn } from '@core/primitives/styling/browser/cn';
import { defineViewRuntime } from '@core/primitives/views/react';

const PROJECT_ACTIONS = [
  {
    label: '打开项目',
    description: '从现有本地目录添加项目',
    icon: FolderOpen,
    modalArgs: { mode: 'pick' },
  },
  {
    label: '克隆仓库',
    description: '通过 URL 克隆 Git 仓库',
    icon: Download,
    modalArgs: { mode: 'clone' },
  },
] as const;

function HomeTitlebar() {
  const { isLeftOpen } = useWorkspaceLayoutContext();
  return isLeftOpen ? null : <BorderlessTitlebar />;
}

export function HomeMainPanel() {
  const openAddProjectModal = useOpenModal('addProjectModal');
  const { selectedIndex, setSelectedIndex } = useArrowKeyNavigation(
    PROJECT_ACTIONS.length,
    (index) => {
      void openAddProjectModal(PROJECT_ACTIONS[index].modalArgs);
    }
  );

  return (
    <motion.div
      className="flex h-full flex-col overflow-y-auto bg-background text-foreground"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.5, ease: 'easeOut' }}
    >
      <div className="container mx-auto flex min-h-full max-w-6xl flex-1 flex-col justify-center px-8 py-8">
        <div className="mb-3 text-center">
          <div className="mb-3 flex items-center justify-center">
            <PlyShimmerLogo
              height={32}
              color="var(--em-foreground)"
              shimmerColor="var(--em-foreground-passive)"
            />
          </div>
        </div>
        <div className="mx-auto mt-8 flex w-full max-w-md flex-col gap-1">
          {PROJECT_ACTIONS.map((action, i) => (
            <HomeProjectAction
              key={action.label}
              label={action.label}
              description={action.description}
              icon={action.icon}
              isSelected={i === selectedIndex}
              onMouseEnter={() => setSelectedIndex(i)}
              onClick={() => void openAddProjectModal(action.modalArgs)}
            />
          ))}
        </div>
      </div>
    </motion.div>
  );
}

function HomeProjectAction({
  label,
  description,
  icon: Icon,
  isSelected,
  onClick,
  onMouseEnter,
}: {
  label: string;
  description: string;
  icon: LucideIcon;
  isSelected: boolean;
  onClick: () => void;
  onMouseEnter: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      onMouseEnter={onMouseEnter}
      className={cn(
        menuItemBase({ fullWidth: true }),
        'justify-between hover:bg-background-1',
        isSelected && 'bg-background-1'
      )}
    >
      <div className="flex items-center gap-3">
        <Icon className="size-7 shrink-0 text-foreground-passive" strokeWidth={1} />
        <div className="flex flex-col gap-1 text-left">
          <span
            className={cn(
              'text-sm whitespace-nowrap text-foreground-muted transition-colors',
              isSelected && 'text-foreground'
            )}
          >
            {label}
          </span>
          <span className="text-xs text-foreground-passive">{description}</span>
        </div>
      </div>
      {isSelected && <Shortcut hotkey="Enter" variant="keycaps" />}
    </button>
  );
}

export const homeViewRuntime = defineViewRuntime(homeViewDef, {
  slots: {
    wrap: Fragment,
    titlebar: HomeTitlebar,
    main: HomeMainPanel,
  },
});
