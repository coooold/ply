import { Button } from '@ply/ui/react/primitives';
import { Loader2, TriangleAlert } from 'lucide-react';
import { observer } from 'mobx-react-lite';
import { useLayoutEffect, type ReactNode } from 'react';
import {
  CreateConversationButton,
  PaneNewConversationButton,
} from '@core/features/conversations/contributions/browser/create-conversation-button';
import { isUnregisteredProject } from '@core/features/projects/api/browser/stores/project';
import type { ProjectContextError } from '@core/features/projects/api/browser/stores/project-context';
import {
  asAvailableProject,
  getProjectManagerStore,
  getProjectStore,
  projectDisplayName,
  projectViewKind,
} from '@core/features/projects/api/browser/stores/project-selectors';
import { ProjectAvailabilityBoundary } from '@core/features/projects/contributions/browser/project-availability-boundary';
import { useConfirmDeleteProject } from '@core/features/projects/contributions/browser/use-confirm-delete-project';
import { projectWorkbenchToken } from '@core/features/projects/contributions/project-stores';
import { projectViewDef } from '@core/features/projects/contributions/views';
import { BorderlessTitlebar } from '@core/features/workbench/contributions/browser/BorderlessTitlebar';
import { WorkbenchPaneLayout } from '@core/features/workbench/contributions/browser/tabs/workbench-pane-layout';
import { useCurrentViewParams } from '@core/primitives/navigation/browser/navigation-hooks';
import { cn } from '@core/primitives/styling/browser/cn';
import type { ProjectWorkbench } from '../../stores/project-workbench';
import { ProjectErrorDetails } from '../project-error-details';
import { ActiveProject } from './active-project';
import { PendingProjectStatus } from './pending-project';
import { ProjectHeader } from './project-header';

export function ProjectMainPanel() {
  return (
    <div className="relative flex h-full min-h-0 flex-1 flex-col overflow-hidden">
      <ProjectMainPanelContent />
    </div>
  );
}

const ProjectMainPanelContent = observer(function ProjectMainPanelContent() {
  const {
    params: { projectId },
  } = useCurrentViewParams(projectViewDef);
  const store = getProjectStore(projectId);
  const kind = projectViewKind(store);
  const displayName = projectDisplayName(store) ?? '此项目';
  const confirmDeleteProject = useConfirmDeleteProject();
  const context = asAvailableProject(store);
  const workbench =
    kind === 'ready' && context?.project.type === 'local'
      ? context.get(projectWorkbenchToken)
      : null;

  useLayoutEffect(() => {
    workbench?.setViewActive(true);
    return () => workbench?.setViewActive(false);
  }, [workbench]);

  if (kind !== 'ready') {
    let fallback: ReactNode;
    if (kind === 'creating' && store && isUnregisteredProject(store)) {
      fallback = <PendingProjectStatus project={store} />;
    } else if (kind === 'legacy-ssh') {
      fallback = (
        <ProjectPageShell projectId={projectId}>
          <ProjectAvailabilityBoundary projectId={projectId} layout="inline" />
        </ProjectPageShell>
      );
    } else if (kind === 'hydrating') {
      fallback = (
        <ProjectPageShell projectId={projectId}>
          <ProjectContextHydratingPanel />
        </ProjectPageShell>
      );
    } else if (kind === 'context_error' && store?.context?.kind === 'failed') {
      fallback = (
        <ProjectPageShell projectId={projectId}>
          <ProjectContextErrorPanel
            error={store.context.error}
            onRemove={() => {
              void confirmDeleteProject({ projectId, projectLabel: displayName });
            }}
            onRetry={() => {
              void getProjectManagerStore().hydrateProjectContext(projectId);
            }}
          />
        </ProjectPageShell>
      );
    } else {
      fallback = <div className="flex flex-1 items-center justify-center text-foreground-muted" />;
    }
    return (
      <>
        <BorderlessTitlebar />
        {fallback}
      </>
    );
  }

  if (workbench?.hasTabs) {
    return (
      <>
        <BorderlessTitlebar inFlow />
        <WorkbenchPaneLayout
          key={projectId}
          paneLayout={workbench.paneLayout}
          storage={workbench.storage}
          trailingSlot={<PaneNewConversationButton projectId={projectId} taskId={null} />}
        />
      </>
    );
  }

  return (
    <ActiveProject
      renderPage={(content, repositoryHeader) => (
        <>
          <BorderlessTitlebar inFlow>
            {repositoryHeader && (
              <section aria-label="仓库概览" className="min-w-0 flex-1">
                {repositoryHeader}
              </section>
            )}
            {workbench && (
              <div className="ml-auto shrink-0 [-webkit-app-region:no-drag]">
                <CreateConversationButton
                  projectId={projectId}
                  taskId={null}
                  onCreated={(id) => workbench.openConversation(id)}
                />
              </div>
            )}
          </BorderlessTitlebar>
          <ProjectPageShell projectId={projectId} titlebarInFlow>
            <ProjectAvailabilityBoundary projectId={projectId} layout="inline">
              {workbench && <ProjectConversations workbench={workbench} />}
              {content}
            </ProjectAvailabilityBoundary>
          </ProjectPageShell>
        </>
      )}
    />
  );
});

const ProjectConversations = observer(function ProjectConversations({
  workbench,
}: {
  workbench: ProjectWorkbench;
}) {
  const conversations = Array.from(workbench.conversations?.conversations.values() ?? []);
  if (conversations.length === 0) return null;
  return (
    <section aria-label="项目对话" className="flex min-w-0 flex-col items-start gap-1">
      <h2 className="text-xs font-medium text-foreground-muted">项目对话</h2>
      {conversations.map(({ data }) => (
        <Button
          key={data.id}
          variant="ghost"
          size="sm"
          className="max-w-full justify-start"
          onClick={() => workbench.openConversation(data.id)}
        >
          <span className="truncate">{data.title}</span>
        </Button>
      ))}
    </section>
  );
});

export function ProjectPageShell({
  children,
  projectId,
  titlebarInFlow = false,
}: {
  children: ReactNode;
  projectId: string;
  titlebarInFlow?: boolean;
}) {
  return (
    <div
      data-project-page-scroll
      className={cn(
        '@container/project flex min-h-0 w-full flex-1 flex-col overflow-x-hidden overflow-y-auto',
        !titlebarInFlow && 'h-full'
      )}
    >
      <div
        className={cn(
          'flex min-h-full w-full px-4 pb-4 @xl/project:px-6 @3xl/project:px-8',
          titlebarInFlow ? 'pt-4' : 'pt-10'
        )}
      >
        <div
          data-project-page-content
          className="flex min-h-0 w-full min-w-0 flex-1 flex-col gap-4"
        >
          <ProjectHeader projectId={projectId} />
          {children}
        </div>
      </div>
    </div>
  );
}

function ProjectContextHydratingPanel() {
  return (
    <div className="flex min-h-64 w-full flex-1 flex-col items-center justify-center gap-3">
      <Loader2 className="h-5 w-5 animate-spin text-foreground-passive" />
      <p className="font-sans text-xs text-foreground-passive">正在加载项目…</p>
    </div>
  );
}

export function ProjectContextErrorPanel({
  error,
  onRemove,
  onRetry,
}: {
  error: ProjectContextError;
  onRemove: () => void;
  onRetry: () => void;
}) {
  const detail =
    error.type === 'invalid-project-record'
      ? '保存的项目记录无效。'
      : error.stage === 'memento'
        ? '无法加载已保存的项目视图状态。'
        : '无法初始化项目状态。';
  return (
    <div className="flex min-h-64 w-full flex-1 flex-col items-center justify-center p-8">
      <div className="flex max-w-sm flex-col items-center gap-3 text-center">
        <TriangleAlert className="size-6 text-foreground-destructive" aria-hidden="true" />
        <p className="font-sans text-sm font-medium text-foreground-destructive">无法加载项目</p>
        <p className="font-sans text-xs text-foreground-muted">{detail}</p>
        <div className="mt-2 flex items-center gap-2">
          <Button type="button" size="sm" variant="secondary" onClick={onRetry}>
            重试
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={onRemove}>
            移除项目
          </Button>
        </div>
        <ProjectErrorDetails message={error.message} />
      </div>
    </div>
  );
}
