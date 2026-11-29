import type { GitRemote } from '@ply/core/runtimes/git/api';
import type { Result } from '@ply/shared';
import { Field } from '@ply/ui/react/primitives';
import { observer } from 'mobx-react-lite';
import { useEffect } from 'react';
import { getGitRepositoryStore } from '@core/features/source-control/api/browser/stores/source-control-selectors';
import type {
  MigrateProjectConfigRequest,
  ProjectConfigMigration,
  WriteProjectConfigRequest,
} from '@core/primitives/project-settings/api';
import type { ProjectHostObservation } from '../../../api/host-observation';
import type {
  MigrateProjectConfigResult,
  ProjectSettingsDomainPatch,
  ProjectSettingsDomains,
  ProjectSettingsError,
  ProjectSettingsPage,
} from '../../../api/project-settings-page';
import { ProjectSettingsFooter } from './project-settings-footer';
import { BaseProjectSettingsSection } from './sections/base-project-settings-section';
import { ShareableSettingsSection } from './sections/shareable-project-settings-section';
import { useProjectSettingsForm } from './use-project-settings-form';

export interface ProjectSettingsFormProps {
  projectId: string;
  domains: ProjectSettingsDomains;
  configMigrations: ProjectConfigMigration[];
  hostActionReason: string | null;
  hostObservationKind: ProjectHostObservation<unknown>['kind'];
  onSuccess: () => void;
  active?: boolean;
  onEditStateChange?: (state: 'clean' | 'dirty' | 'saving') => void;
  save: (
    patch: ProjectSettingsDomainPatch
  ) => Promise<Result<ProjectSettingsPage, ProjectSettingsError>>;
  writeConfigToRepo: (
    request: WriteProjectConfigRequest
  ) => Promise<Result<ProjectSettingsPage, ProjectSettingsError>>;
  migrateProjectConfig: (
    request: MigrateProjectConfigRequest
  ) => Promise<Result<MigrateProjectConfigResult, ProjectSettingsError>>;
}

const EMPTY_REMOTES: GitRemote[] = [];

export const ProjectSettingsForm = observer(function ProjectSettingsForm({
  projectId,
  domains,
  configMigrations,
  hostActionReason,
  hostObservationKind,
  onSuccess,
  active = true,
  onEditStateChange,
  save,
  writeConfigToRepo,
  migrateProjectConfig,
}: ProjectSettingsFormProps) {
  const repo = getGitRepositoryStore(projectId);
  const remotes = repo?.remotes ?? EMPTY_REMOTES;
  const formModel = useProjectSettingsForm({
    domains,
    remotes,
    configMigrations,
    onSuccess,
    save,
    writeConfigToRepo,
    migrateProjectConfig,
  });

  const editState =
    formModel.saveStatus === 'saving' ? 'saving' : formModel.dirty ? 'dirty' : 'clean';
  useEffect(() => {
    onEditStateChange?.(editState);
    return () => onEditStateChange?.('clean');
  }, [editState, onEditStateChange]);

  return (
    <div className="flex w-full flex-col">
      <div className="px-0.5 py-2">
        {hostObservationKind === 'stale' ? (
          <p role="status" className="pb-2 text-xs text-foreground-muted">
            本地运行环境暂不可用，仓库设置可能不是最新的。
          </p>
        ) : null}
        <Field.Group>
          <BaseProjectSettingsSection
            projectId={projectId}
            gitIdentityForm={formModel.form.gitIdentity}
            placementForm={formModel.form.placement}
            placement={domains.placement}
            remotes={remotes}
            worktreeDirectoryError={formModel.worktreeDirectoryError}
            updateGitIdentity={formModel.updateGitIdentity}
            updatePlacement={formModel.updatePlacement}
            hostActionReason={hostActionReason}
            hostObservationKind={hostObservationKind}
          />
          {hostObservationKind === 'unavailable' ? (
            <div
              role="status"
              className="border-t border-border py-6 text-sm text-foreground-muted"
            >
              本地运行环境就绪后，才能访问仓库设置。
            </div>
          ) : (
            <ShareableSettingsSection
              lifecycleForm={formModel.form.lifecycle}
              fileHandlingForm={formModel.form.fileHandling}
              environmentForm={formModel.form.environment}
              updateLifecycle={formModel.updateLifecycle}
              updateFileHandling={formModel.updateFileHandling}
              updateEnvironment={formModel.updateEnvironment}
              getOverrideSources={formModel.getOverrideSources}
              lifecycle={domains.lifecycle}
              fileHandling={domains.fileHandling}
              configMigrations={formModel.configMigrations}
              importDisabled={formModel.importDisabled}
              openImportConfigModal={formModel.openImportConfigModal}
              hostActionReason={hostActionReason}
            />
          )}
        </Field.Group>
      </div>
      {active && (
        <ProjectSettingsFooter
          dirty={formModel.dirty}
          saveStatus={formModel.saveStatus}
          canShareConfig={formModel.canShareConfig}
          shareDisabled={formModel.shareDisabled}
          hostActionReason={hostActionReason}
          onShare={formModel.openShareConfigModal}
          onUndo={formModel.handleUndo}
          onSave={() => void formModel.handleSave()}
        />
      )}
    </div>
  );
});
