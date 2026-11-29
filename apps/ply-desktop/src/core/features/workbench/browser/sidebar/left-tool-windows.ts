import { Files, FolderTree, ListTodo } from 'lucide-react';

export const LEFT_TOOL_WINDOWS = [
  { id: 'requirements', label: '需求', Icon: ListTodo },
  { id: 'projects', label: '项目', Icon: FolderTree },
  { id: 'files', label: '文件', Icon: Files },
] as const;

export type LeftToolWindowId = (typeof LEFT_TOOL_WINDOWS)[number]['id'];

export function leftToolWindowPanelId(id: LeftToolWindowId) {
  return `left-tool-window-${id}`;
}
