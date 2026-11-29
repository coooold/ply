import { observer } from 'mobx-react-lite';
import { useEffect } from 'react';
import {
  asAvailableProject,
  getProjectStore,
  getProjectViewStore,
} from '@core/features/projects/api/browser/stores/project-selectors';
import {
  ProjectTaskArea,
  type RenderProjectPage,
} from '@core/features/projects/browser/components/task-view/project-task-area';
import { projectViewDef } from '@core/features/projects/contributions/views';
import { useCurrentViewParams } from '@core/primitives/navigation/browser/navigation-hooks';

export const ActiveProject = observer(function ActiveProject({
  renderPage,
}: {
  renderPage?: RenderProjectPage;
}) {
  const {
    params: { projectId },
  } = useCurrentViewParams(projectViewDef);
  const context = asAvailableProject(getProjectStore(projectId));
  const view = getProjectViewStore(projectId);
  const restoreWorkspaces = Boolean(context && view?.restoringWorkspaceManagement);

  useEffect(() => {
    // The repository overview is always included, so the legacy selection needs no separate view.
    if (restoreWorkspaces) view?.finishWorkspaceManagementRestore();
  }, [restoreWorkspaces, view]);

  if (!context || !view) return renderPage?.(null) ?? null;

  return <ProjectTaskArea key={projectId} projectId={projectId} renderPage={renderPage} />;
});
