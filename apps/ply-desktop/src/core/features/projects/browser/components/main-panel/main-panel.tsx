import { Button } from '@ply/ui/react/primitives';
import { Loader2, TriangleAlert } from 'lucide-react';
import { observer } from 'mobx-react-lite';
import type { ReactNode } from 'react';
import { DirectoryFileEditor } from '@core/features/editor/contributions/browser/directory-file-editor';
import { isUnregisteredProject } from '@core/features/projects/api/browser/stores/project';
import type { ProjectContextError } from '@core/features/projects/api/browser/stores/project-context';
import {
  asAvailableProject,
  getProjectManagerStore,
  getProjectStore,
  projectDisplayName,
  projectViewKind,
} from '@core/features/projects/api/browser/stores/project-selectors';
import { projectLiveActionDisabledReason } from '@core/features/projects/browser/project-availability-presentation';
import { ProjectAvailabilityBoundary } from '@core/features/projects/contributions/browser/project-availability-boundary';
import { useConfirmDeleteProject } from '@core/features/projects/contributions/browser/use-confirm-delete-project';
import { projectViewStoreToken } from '@core/features/projects/contributions/project-stores';
import { projectViewDef } from '@core/features/projects/contributions/views';
import { BorderlessTitlebar } from '@core/features/workbench/contributions/browser/BorderlessTitlebar';
import { useCurrentViewParams } from '@core/primitives/navigation/browser/navigation-hooks';
import { cn } from '@core/primitives/styling/browser/cn';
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

  const context = asAvailableProject(store);
  if (context?.project.type === 'local') {
    const view = context.get(projectViewStoreToken);
    const filePath = view.openedFilePath;
    if (filePath) {
      return (
        <>
          <BorderlessTitlebar inFlow />
          <DirectoryFileEditor
            key={JSON.stringify([projectId, context.project.path, filePath])}
            rootPath={context.project.path}
            path={filePath}
            unavailableReason={projectLiveActionDisabledReason({
              host: { kind: 'local' },
              state: context.host.state,
            })}
            onClose={() => view.closeFile(filePath)}
          />
        </>
      );
    }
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
          </BorderlessTitlebar>
          <ProjectPageShell projectId={projectId} titlebarInFlow>
            <ProjectAvailabilityBoundary projectId={projectId} layout="inline">
              {content}
            </ProjectAvailabilityBoundary>
          </ProjectPageShell>
        </>
      )}
    />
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
