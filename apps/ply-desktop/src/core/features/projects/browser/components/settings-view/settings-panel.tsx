import { Button, Spinner } from '@ply/ui/react/primitives';
import { observer } from 'mobx-react-lite';
import { useState } from 'react';
import { ProjectOrchestrationSettings } from '@core/features/orchestration/contributions/browser/project-orchestration-settings';
import {
  asAvailableProject,
  getProjectSettingsStore,
  getProjectStore,
} from '@core/features/projects/api/browser/stores/project-selectors';
import { ProjectSettingsForm } from '@core/features/projects/browser/components/settings-view/project-settings-form';
import { getProjectLiveActionDisabledReason } from '@core/features/projects/contributions/browser/project-live-action-guard';
import type {
  ProjectDurableSettingsDomains,
  ProjectSettingsDomains,
} from '../../../api/project-settings-page';

export const SettingsPanel = observer(function SettingsPanel({
  projectId,
  onProjectEditState,
  onOrchestrationEditState,
}: {
  projectId: string;
  onProjectEditState: (state: 'clean' | 'dirty' | 'saving') => void;
  onOrchestrationEditState: (state: 'clean' | 'dirty' | 'saving') => void;
}) {
  const [orchestrationVisited, setOrchestrationVisited] = useState(false);
  const [section, setSection] = useState<'project' | 'orchestration'>('project');
  const context = asAvailableProject(getProjectStore(projectId));
  const store = getProjectSettingsStore(projectId);
  const hostDomains = store?.hostDomains;
  const domains =
    store?.domains ??
    (store?.durableDomains ? unavailableSettingsDomains(store.durableDomains) : null);
  const configMigrations = store?.configMigrations;
  const hostActionReason = context
    ? (getProjectLiveActionDisabledReason(projectId) ??
      (hostDomains?.kind === 'unavailable'
        ? '本地运行环境加载完毕后，才能访问这些项目设置。'
        : null))
    : null;

  if ((!domains || !configMigrations) && store?.pageData.error) {
    return (
      <div className="flex flex-col items-center justify-center gap-3 px-6 py-10 text-center">
        <div className="flex flex-col gap-1">
          <p className="text-sm font-medium">无法加载项目设置</p>
          <p className="text-sm text-foreground-muted">{store.pageData.error}</p>
        </div>
        <Button
          type="button"
          variant="secondary"
          disabled={store.pageData.loading}
          onClick={() => void store.load()}
        >
          {store.pageData.loading ? '正在重试…' : '重试'}
        </Button>
      </div>
    );
  }

  if (!context || !store || !domains || !configMigrations) {
    return (
      <div className="flex items-center justify-center py-10">
        <Spinner />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex gap-1">
        <Button
          size="sm"
          variant={section === 'project' ? 'secondary' : 'ghost'}
          aria-pressed={section === 'project'}
          onClick={() => setSection('project')}
        >
          项目配置
        </Button>
        <Button
          size="sm"
          variant={section === 'orchestration' ? 'secondary' : 'ghost'}
          aria-pressed={section === 'orchestration'}
          onClick={() => {
            setOrchestrationVisited(true);
            setSection('orchestration');
          }}
        >
          任务编排
        </Button>
      </div>
      <div hidden={section !== 'project'}>
        <ProjectSettingsForm
          key={projectId}
          projectId={projectId}
          onEditStateChange={onProjectEditState}
          active={section === 'project'}
          domains={domains}
          configMigrations={configMigrations}
          hostActionReason={hostActionReason}
          hostObservationKind={hostDomains?.kind ?? 'unavailable'}
          onSuccess={() => {}}
          save={(s) => store.save(s)}
          writeConfigToRepo={(request) => store.writeConfigToRepo(request)}
          migrateProjectConfig={(request) => store.migrateProjectConfig(request)}
        />
      </div>
      {orchestrationVisited && (
        <div hidden={section !== 'orchestration'}>
          <ProjectOrchestrationSettings
            projectId={projectId}
            onEditStateChange={onOrchestrationEditState}
          />
        </div>
      )}
    </div>
  );
});

function unavailableSettingsDomains(
  durable: ProjectDurableSettingsDomains
): ProjectSettingsDomains {
  return {
    gitIdentity: durable.gitIdentity,
    integrationAccounts: durable.integrationAccounts,
    placement: {
      ...durable.placement,
      layers: {
        hostWorktreeRoot: null,
        builtInWorktreeRoot: '',
        homeDirectory: '',
        hostTmux: null,
        appDefaultTmux: false,
      },
      resolved: {
        worktreeRoot: { value: '', provenance: { kind: 'unresolvable' } },
        tmux: {
          value: durable.placement.stored.tmux ?? false,
          provenance:
            durable.placement.stored.tmux === undefined
              ? { kind: 'inferred', from: 'app default' }
              : { kind: 'set' },
        },
      },
    },
    lifecycle: {
      personal: {},
      team: {},
      resolved: {
        autoRunSetup: { value: false, from: 'built-in' },
        autoRunRun: { value: false, from: 'built-in' },
      },
      sources: { prepare: [], setup: [], run: [], teardown: [] },
      writeTargets: [],
    },
    fileHandling: {
      personal: {},
      team: {},
      resolved: { preservePatterns: { value: [], from: 'built-in' } },
      sources: [],
      writeTargets: [],
    },
    environment: {
      personal: {},
      resolved: { env: { value: {}, from: 'built-in' } },
    },
  };
}
