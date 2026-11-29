import { observer } from 'mobx-react-lite';
import type { ReactNode } from 'react';
import {
  asAvailableProject,
  getProjectStore,
} from '@core/features/projects/api/browser/stores/project-selectors';
import { WorkspaceDetailPage } from '@core/features/workspaces/contributions/browser/workspace-detail-page';
import { TaskList } from './task-list';
import type { RenderTaskWorktreeDetails } from './task-row';

export type RenderProjectPage = (content: ReactNode, repositoryHeader?: ReactNode) => ReactNode;

export const ProjectTaskArea = observer(function ProjectTaskArea({
  projectId,
  renderPage,
}: {
  projectId: string;
  renderPage?: RenderProjectPage;
  /** @deprecated The repository overview no longer has an open state. */
  initialWorkspaceManagementOpen?: boolean;
}) {
  const context = asAvailableProject(getProjectStore(projectId));

  function renderArea(
    repositoryHeader?: ReactNode,
    renderTaskWorktreeDetails?: RenderTaskWorktreeDetails,
    workspaceNotices?: ReactNode
  ) {
    const content = (
      <>
        {workspaceNotices}
        <section aria-label="项目任务" className="flex min-h-72 min-w-0 flex-1 flex-col">
          <TaskList renderTaskWorktreeDetails={renderTaskWorktreeDetails} />
        </section>
      </>
    );
    if (renderPage) return renderPage(content, repositoryHeader);

    return (
      <>
        {repositoryHeader && (
          <section aria-label="仓库概览" className="min-w-0 shrink-0">
            {repositoryHeader}
          </section>
        )}
        {content}
      </>
    );
  }

  if (context?.project.type !== 'local') return renderArea();

  return (
    <WorkspaceDetailPage projectId={projectId} scope={{ kind: 'local' }} host={context.host}>
      {renderArea}
    </WorkspaceDetailPage>
  );
});
