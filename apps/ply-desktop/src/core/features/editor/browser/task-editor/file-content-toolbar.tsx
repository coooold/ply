import { Button, ToggleGroup } from '@ply/ui/react/primitives';
import { Save } from 'lucide-react';
import { observer } from 'mobx-react-lite';
import type { FileTabResource } from '@core/features/editor/api/browser/task-editor/stores/file-tab-resource';
import { relativeToWorkspace } from '@core/features/workspaces/api/browser/workspace-path';
import { useEditorContext } from './editor-provider';

interface FileContentToolbarProps {
  tab: FileTabResource;
  canToggle: boolean;
  editable: boolean;
  workspacePath?: string;
}

/** Top bar shown on every file tab: file path on the left, Raw/Preview tabs on the right. */
export const FileContentToolbar = observer(function FileContentToolbar({
  tab,
  canToggle,
  editable,
  workspacePath,
}: FileContentToolbarProps) {
  const { canSave, saveActiveFile } = useEditorContext();
  const displayPath =
    tab.inWorkspace && workspacePath
      ? relativeToWorkspace(workspacePath, tab.path)
      : tab.displayPath;
  return (
    <div className="flex h-[41px] shrink-0 items-center justify-between gap-2 border-b border-border bg-(--em-surface) px-2">
      <span
        className="min-w-0 flex-1 truncate text-xs text-foreground-passive"
        title={tab.displayPath}
      >
        {displayPath}
      </span>
      {editable && (
        <Button variant="ghost" size="sm" disabled={!canSave} onClick={saveActiveFile}>
          <Save aria-hidden="true" className="size-3.5" />
          保存
        </Button>
      )}
      {canToggle && (
        <ToggleGroup.Root
          multiple={false}
          value={[tab.viewMode]}
          onValueChange={([value]) => {
            if (value === 'preview' || value === 'source') tab.setViewMode(value);
          }}
        >
          <ToggleGroup.Item size="sm" value="source" className="text-xs">
            源码
          </ToggleGroup.Item>
          <ToggleGroup.Item size="sm" value="preview" className="text-xs">
            预览
          </ToggleGroup.Item>
        </ToggleGroup.Root>
      )}
    </div>
  );
});
