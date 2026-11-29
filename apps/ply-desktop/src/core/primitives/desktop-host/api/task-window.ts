import { z } from 'zod';

const id = z.string().trim().min(1).max(255);
export const taskWindowTargetSchema = z.object({
  projectId: id,
  taskId: id,
  conversationId: id.optional(),
});
export type TaskWindowTarget = z.infer<typeof taskWindowTargetSchema>;

export function taskWindowUrl(rendererUrl: string, target: TaskWindowTarget): string {
  const url = new URL(rendererUrl);
  url.searchParams.set('window', 'task');
  url.searchParams.set('projectId', target.projectId);
  url.searchParams.set('taskId', target.taskId);
  if (target.conversationId) url.searchParams.set('conversationId', target.conversationId);
  else url.searchParams.delete('conversationId');
  return url.href;
}

export function parseTaskWindow(search: string): TaskWindowTarget | undefined {
  const params = new URLSearchParams(search);
  if (params.get('window') !== 'task') return undefined;
  const parsed = taskWindowTargetSchema.safeParse({
    projectId: params.get('projectId'),
    taskId: params.get('taskId'),
    conversationId: params.get('conversationId') ?? undefined,
  });
  return parsed.success ? parsed.data : undefined;
}
