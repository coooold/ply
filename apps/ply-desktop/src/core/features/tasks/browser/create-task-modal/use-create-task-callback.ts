import type { AgentProviderId } from '@ply/plugins/agents/types';
import { useCallback, useRef, useState } from 'react';
import { getTaskManagerStore } from '@core/features/tasks/api/browser/task-state/task-selectors';
import type { InitialConversationState } from '@core/features/tasks/contributions/browser/task-config/initial-conversation-section';
import { taskViewDef } from '@core/features/tasks/contributions/views';
import { log } from '@core/primitives/logging/browser/logger';
import type { NavigateFnTyped } from '@core/primitives/navigation/browser/navigation-hooks';
import { buildTaskCreationConfig } from './build-create-task-params';
import type { CreateTaskState } from './use-create-task-state';

interface UseCreateTaskCallbackParams {
  selectedProjectId: string | undefined;
  state: CreateTaskState;
  initialConversation: InitialConversationState;
  navigate: NavigateFnTyped;
  onSubmitted: (providerId: AgentProviderId | undefined) => void;
}

export function useCreateTaskCallback({
  selectedProjectId,
  state,
  initialConversation,
  navigate,
  onSubmitted,
}: UseCreateTaskCallbackParams): {
  handleCreateTask: () => void;
  canCreate: boolean;
  isSubmitting: boolean;
} {
  const submitting = useRef(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const canCreate = !!selectedProjectId && state.isValid && initialConversation.settingsReady;

  const handleCreateTask = useCallback(async () => {
    if (!selectedProjectId || !canCreate || submitting.current) return;
    const taskManager = getTaskManagerStore(selectedProjectId);
    if (!taskManager) return;

    submitting.current = true;
    setIsSubmitting(true);
    try {
      await initialConversation.flushSettings();
    } catch (error) {
      submitting.current = false;
      setIsSubmitting(false);
      log.error('Could not save conversation settings', error);
      return;
    }
    const id = crypto.randomUUID();
    const taskConfig = buildTaskCreationConfig(state, initialConversation);
    void taskManager
      .createTask({
        id,
        projectId: selectedProjectId,
        taskConfig,
        workspaceConfig: state.workspaceConfig.resolvedConfig,
      })
      .catch((e) => log.error('create task failed', e));

    navigate(taskViewDef({ projectId: selectedProjectId, taskId: id }));
    onSubmitted(taskConfig.initialConversation?.provider);
  }, [selectedProjectId, state, initialConversation, navigate, onSubmitted, canCreate]);

  return { handleCreateTask: () => void handleCreateTask(), canCreate, isSubmitting };
}
