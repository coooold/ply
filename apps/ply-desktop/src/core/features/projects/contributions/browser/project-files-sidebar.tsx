import { observer } from 'mobx-react-lite';
import { DirectoryFilesTree } from '@core/features/editor/contributions/browser/directory-files-tree';
import {
  asAvailableProject,
  getProjectStore,
} from '@core/features/projects/api/browser/stores/project-selectors';
import { projectLiveActionDisabledReason } from '@core/features/projects/browser/project-availability-presentation';
import { projectViewStoreToken } from '@core/features/projects/contributions/project-stores';
import { projectViewDef } from '@core/features/projects/contributions/views';
import { useCurrentViewParams } from '@core/primitives/navigation/browser/navigation-hooks';

export const ProjectFilesSidebar = observer(function ProjectFilesSidebar() {
  const {
    params: { projectId },
  } = useCurrentViewParams(projectViewDef);
  const context = asAvailableProject(getProjectStore(projectId));
  if (context?.project.type !== 'local') return null;

  const { path, repositoryWorkspaceId } = context.project;
  const view = context.get(projectViewStoreToken);
  return (
    <DirectoryFilesTree
      key={JSON.stringify([projectId, path])}
      projectId={projectId}
      rootPath={path}
      scopeId={repositoryWorkspaceId ?? projectId}
      host={context.host}
      unavailableReason={projectLiveActionDisabledReason({
        host: { kind: 'local' },
        state: context.host.state,
      })}
      label="项目文件"
      selectedPath={view.openedFilePath}
      onOpenFile={(filePath) => view.openFile(filePath)}
    />
  );
});
