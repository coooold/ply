import { when } from 'mobx';
import { conversationRegistry } from '@core/features/conversations/api/browser/stores/conversation-registry';
import { getTaskComposition } from '@core/features/workbench/api/browser/task-composition-selectors';

export function focusTaskConversation(
  projectId: string,
  taskId: string,
  conversationId: string,
  onError: (error: Error) => void
) {
  return when(
    // The task can become available before its conversation list has loaded.
    // Wait for the chat record before opening its tab.
    () =>
      !!getTaskComposition(projectId, taskId) &&
      !!conversationRegistry.get(taskId)?.conversations.has(conversationId),
    () => {
      const conversation = conversationRegistry.get(taskId)?.conversations.get(conversationId);
      if (!conversation) return;
      getTaskComposition(projectId, taskId)?.paneLayout.open(
        'acp-chat',
        { conversationId },
        { preview: false }
      );
    },
    {
      timeout: 10_000,
      onError: (error) => {
        onError(error);
      },
    }
  );
}
