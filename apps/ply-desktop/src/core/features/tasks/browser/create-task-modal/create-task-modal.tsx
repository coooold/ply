import type { AgentProviderId } from '@ply/plugins/agents/types';
import type { PullRequest } from '@ply/plugins/pull-requests/schemas';
import { Dialog } from '@ply/ui/react/primitives';
import { observer } from 'mobx-react-lite';
import { useMemo } from 'react';
import { firstAvailableProjectId } from '@core/features/projects/api/browser/stores/project-selectors';
import { useProjectGitContext } from '@core/features/tasks/api/browser/create-task-modal/use-project-git-context';
import { MISSING_BRANCH_REASON } from '@core/features/tasks/api/browser/create-task-modal/use-workspace-config';
import { useTaskSettings } from '@core/features/tasks/api/browser/hooks/useTaskSettings';
import { taskHostActionAvailability } from '@core/features/tasks/api/browser/task-state/task-selectors';
import { ConversationField } from '@core/features/tasks/contributions/browser/task-config/conversation-field';
import { useInitialConversationState } from '@core/features/tasks/contributions/browser/task-config/initial-conversation-section';
import { TaskConfigPanel } from '@core/features/tasks/contributions/browser/task-config/task-config-panel';
import { TaskStateProvider } from '@core/features/tasks/contributions/browser/task-config/task-state-context';
import { WorkspaceSettingsSection } from '@core/features/tasks/contributions/browser/task-config/workspace-settings-section';
import { taskCreationMemento } from '@core/features/tasks/contributions/mementos';
import { useModalController } from '@core/manifests/browser/modal-api';
import { projectAvailabilityUi } from '@core/manifests/browser/project-availability-ui';
import { ConfirmButton } from '@core/primitives/keybindings/browser/confirm-button';
import { useMemento } from '@core/primitives/mementos/react';
import { defineModal } from '@core/primitives/modals/react';
import { useCloseGuard } from '@core/primitives/modals/react/use-close-guard';
import { useNavigate } from '@core/primitives/navigation/browser/navigation-hooks';
import { getNavigation } from '@core/primitives/navigation/browser/navigation-selectors';
import { createTaskModalDefaults, type CreateTaskStrategy } from './create-task-modal-defaults';
import { TaskNameField } from './task-name-field';
import { useCreateTaskCallback } from './use-create-task-callback';
import { useCreateTaskState } from './use-create-task-state';

function useDefaultProjectId(propProjectId?: string): string | undefined {
  return useMemo(() => {
    if (propProjectId) return propProjectId;
    const nav = getNavigation();
    const params = nav.currentRef.params as { projectId?: string };
    const navProjectId =
      nav.currentViewId === 'task' || nav.currentViewId === 'project'
        ? params.projectId
        : undefined;
    return navProjectId ?? firstAvailableProjectId();
    // oxlint-disable-next-line react/exhaustive-deps
  }, []); // computed once on mount
}

type CreateTaskModalProps = {
  projectId?: string;
  strategy?: CreateTaskStrategy;
  initialPR?: PullRequest;
  initialWorkspaceId?: string;
};

export const CreateTaskModal = observer(function CreateTaskModal(props: CreateTaskModalProps) {
  const projectId = useDefaultProjectId(props.projectId);
  return <DirectCreateTaskModal {...props} projectId={projectId} />;
});

const DirectCreateTaskModal = observer(function DirectCreateTaskModal({
  projectId: selectedProjectId,
  strategy: initialStrategy,
  initialWorkspaceId,
}: CreateTaskModalProps) {
  const { complete } = useModalController('taskModal');
  const { defaultBranch, isUnborn, hasRepository, currentBranch, repositoryWorkspaceId } =
    useProjectGitContext(selectedProjectId);
  const defaults = createTaskModalDefaults(initialStrategy, {
    hasIssues: false,
    hasPullRequests: false,
  });
  const state = useCreateTaskState(
    selectedProjectId,
    defaultBranch,
    isUnborn,
    hasRepository,
    currentBranch,
    repositoryWorkspaceId,
    undefined,
    null,
    initialWorkspaceId
  );

  const { includeIssueContextByDefault } = useTaskSettings();
  const [{ recentProviderId }, setTaskCreation] = useMemento(taskCreationMemento);
  const initialConversation = useInitialConversationState(selectedProjectId, undefined, {
    recentProviderId,
  });
  const { navigate } = useNavigate();

  function finish(providerId?: AgentProviderId) {
    if (providerId) setTaskCreation({ version: '1', recentProviderId: providerId });
    complete();
  }

  const { handleCreateTask, canCreate, isSubmitting } = useCreateTaskCallback({
    selectedProjectId,
    state,
    initialConversation,
    navigate,
    onSubmitted: finish,
  });
  useCloseGuard(isSubmitting);
  const createAvailability = selectedProjectId
    ? taskHostActionAvailability(selectedProjectId)
    : ({ kind: 'disabled' } as const);
  const createDisabledReason = !selectedProjectId
    ? '请选择项目。'
    : createAvailability.kind === 'disabled'
      ? (projectAvailabilityUi.getLiveActionDisabledReason(selectedProjectId) ??
        projectAvailabilityUi.defaultLiveActionDisabledReason)
      : state.workspaceConfig.missingBranch
        ? MISSING_BRANCH_REASON
        : undefined;

  const createLabel = isSubmitting ? '创建中…' : '创建';
  return (
    <TaskStateProvider
      workspaceConfig={state.workspaceConfig}
      initialConversation={initialConversation}
      projectId={selectedProjectId}
      isUnborn={isUnborn}
      hasRepository={hasRepository}
      hasPR={state.linkedType === 'pr' && state.linkedPR !== null}
      linkedIssue={state.linkedType === 'issue' ? (state.linkedIssue ?? undefined) : undefined}
      includeIssueContextByDefault={includeIssueContextByDefault}
    >
      <Dialog.Header>
        <Dialog.Title>创建任务</Dialog.Title>
      </Dialog.Header>
      <Dialog.Body>
        <fieldset disabled={isSubmitting} className="space-y-3">
          <TaskNameField state={state.taskName} autoFocus />
          <TaskConfigPanel
            defaultTab={defaults.tab}
            tabs={[
              { value: 'conversation', label: '初始对话', content: <ConversationField /> },
              {
                value: 'workspace',
                label: '工作区设置',
                content: (
                  <WorkspaceSettingsSection
                    defaultOpen={defaults.tab === 'workspace' || !!initialWorkspaceId}
                  />
                ),
              },
            ]}
          />
        </fieldset>
        {createDisabledReason && (
          <p className="mt-2 text-xs text-foreground-muted">{createDisabledReason}</p>
        )}
      </Dialog.Body>
      <Dialog.Footer>
        <ConfirmButton
          variant="primary"
          size="sm"
          disabled={
            !canCreate ||
            initialConversation.issueContextEditorOpen ||
            isSubmitting ||
            !!createDisabledReason
          }
          title={createDisabledReason}
          aria-label={createDisabledReason && `${createLabel}。${createDisabledReason}`}
          onClick={handleCreateTask}
        >
          {createLabel}
        </ConfirmButton>
      </Dialog.Footer>
    </TaskStateProvider>
  );
});

export const taskModal = defineModal<void>()({
  id: 'taskModal',
  component: CreateTaskModal,
  ignoreOutsidePressAfterWindowBlur: true,
});
