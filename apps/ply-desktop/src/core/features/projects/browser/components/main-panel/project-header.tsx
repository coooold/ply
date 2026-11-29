import { parseRepositoryRef } from '@ply/core/primitives/repository/api';
import { StatusIcon } from '@ply/ui/react/components';
import { EntityHeader } from '@ply/ui/react/patterns';
import { Button, DropdownMenu, Heading, Separator } from '@ply/ui/react/primitives';
import {
  EllipsisIcon,
  ExternalLink,
  FolderInput,
  FolderOpen,
  Globe,
  Pencil,
  Settings,
  Trash2,
} from 'lucide-react';
import { observer } from 'mobx-react-lite';
import {
  getProjectStore,
  projectDisplayName,
  projectViewKind,
} from '@core/features/projects/api/browser/stores/project-selectors';
import { useConfirmDeleteProject } from '@core/features/projects/contributions/browser/use-confirm-delete-project';
import { getGitRepositoryStore } from '@core/features/source-control/api/browser/stores/source-control-selectors';
import { useOpenModal } from '@core/manifests/browser/modal-api';
import { openExternal } from '@core/primitives/desktop-host/browser/host-client';

export const ProjectHeader = observer(function ProjectHeader({ projectId }: { projectId: string }) {
  const store = getProjectStore(projectId);
  const project = store?.data;
  const displayName = projectDisplayName(store) ?? '此项目';
  const confirmDeleteProject = useConfirmDeleteProject();
  const openRename = useOpenModal('renameProjectModal');
  const openSettings = useOpenModal('projectSettingsModal');
  const repositoryStore = getGitRepositoryStore(projectId);
  const baseRemoteUrl = repositoryStore?.baseRemote?.url;
  const repository = parseRepositoryRef(repositoryStore?.canonicalRepositoryUrl);
  const repositoryUrl = repository?.repositoryUrl ?? baseRemoteUrl;
  const repositoryLabel = repository?.nameWithOwner ?? baseRemoteUrl?.replace(/^https?:\/\//, '');

  if (!project) return null;

  const ProjectIcon = project.type === 'ssh' ? FolderInput : FolderOpen;

  return (
    <EntityHeader
      className="@container"
      icon={
        <StatusIcon
          aria-hidden
          severity="neutral"
          size="lg"
          icon={<ProjectIcon aria-hidden size={20} />}
        />
      }
      title={
        <Heading level={1} tone="default" className="min-w-0 flex-1 truncate">
          {displayName}
        </Heading>
      }
      actions={
        project.type === 'local' && (
          <>
            {repositoryUrl && repositoryLabel ? (
              <>
                <Button
                  type="button"
                  variant="ghost"
                  title={repositoryLabel}
                  aria-label={repositoryLabel}
                  className="group flex max-w-64 items-center gap-1.5 text-sm text-foreground-muted transition-colors hover:text-foreground"
                  onClick={() => void openExternal(repositoryUrl)}
                >
                  <Globe aria-hidden="true" className="size-3.5" />
                  <span className="hidden truncate @lg:inline">{repositoryLabel}</span>
                  <ExternalLink
                    aria-hidden="true"
                    className="hidden size-3.5 shrink-0 opacity-0 transition-opacity group-hover:opacity-100 @lg:inline"
                  />
                </Button>
                <Separator orientation="vertical" className="h-4 self-center!" />
              </>
            ) : null}
            {projectViewKind(store) === 'ready' && (
              <Button
                type="button"
                variant="secondary"
                size="xs"
                icon
                aria-label="项目设置"
                aria-haspopup="dialog"
                title="项目设置"
                onClick={() => void openSettings({ projectId })}
              >
                <Settings aria-hidden />
              </Button>
            )}
            <DropdownMenu.Root>
              <DropdownMenu.Trigger
                render={
                  <Button type="button" variant="secondary" size="xs" icon aria-label="项目操作" />
                }
              >
                <EllipsisIcon />
              </DropdownMenu.Trigger>
              <DropdownMenu.Content align="end">
                <DropdownMenu.Item
                  onClick={() => {
                    void openRename({ projectId, currentName: displayName });
                  }}
                >
                  <Pencil />
                  重命名项目
                </DropdownMenu.Item>
                <DropdownMenu.Separator />
                <DropdownMenu.Item
                  variant="destructive"
                  onClick={() => {
                    void confirmDeleteProject({ projectId, projectLabel: displayName });
                  }}
                >
                  <Trash2 />
                  移除项目
                </DropdownMenu.Item>
              </DropdownMenu.Content>
            </DropdownMenu.Root>
          </>
        )
      }
    />
  );
});
