import { FileTree } from '@ply/ui/react/components';
import { Link2 } from 'lucide-react';
import { observer } from 'mobx-react-lite';
import { useEffect, useMemo, useState } from 'react';
import { mapFileTreeData } from '@core/features/editor/browser/file-tree/file-tree-data';
import { FilesStore } from '@core/features/editor/browser/task-editor/stores/files-store';
import { FileIcon } from '@core/features/editor/contributions/browser/file-icon';
import type { ProjectHostAccess } from '@core/features/projects/api/browser/stores/project-context';
import { useAppSettingsKey } from '@core/features/settings/api/browser/use-app-settings-key';

/** A browsable file tree for a directory without a task editor or mutation actions. */
export const DirectoryFilesTree = observer(function DirectoryFilesTree({
  projectId,
  rootPath,
  scopeId,
  host,
  unavailableReason,
  label,
  onOpenFile,
  selectedPath,
}: {
  projectId: string;
  rootPath: string;
  scopeId: string;
  host: ProjectHostAccess;
  unavailableReason?: string | null;
  label: string;
  onOpenFile?: (path: string) => void;
  selectedPath?: string | null;
}) {
  const [files, setFiles] = useState<FilesStore | null>(null);
  const [expandedPaths, setExpandedPaths] = useState<ReadonlySet<string>>(() => new Set());
  const { value: settings } = useAppSettingsKey('files');

  useEffect(() => {
    // Browse the original directory using its own listing scope, without attaching a task.
    const store = new FilesStore(projectId, scopeId, rootPath, undefined, host);
    setFiles(store);
    void store.start();
    return () => store.dispose();
  }, [host, projectId, rootPath, scopeId]);

  useEffect(() => {
    files?.setExclusions(settings?.treeExclude);
  }, [files, settings?.treeExclude]);
  useEffect(() => {
    files?.setExpandedPaths(expandedPaths);
  }, [files, expandedPaths]);

  const directoryErrors = files?.directoryErrors;
  const roots = files?.rootNodes;
  const children = files?.childrenById;
  const { rootNodes, childrenById } = useMemo(
    () => mapFileTreeData(roots ?? [], children ?? new Map()),
    [roots, children]
  );
  const unavailable = files?.observation.kind !== 'stale' ? unavailableReason : undefined;

  return (
    <section aria-label={label} className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <FileTree
        rootPath={rootPath}
        rootNodes={rootNodes}
        childrenById={childrenById}
        expandedPaths={expandedPaths}
        selectedPath={selectedPath}
        onOpenFile={onOpenFile ? (node) => onOpenFile(node.path) : undefined}
        isLoading={!unavailable && (files?.isLoading ?? true)}
        error={unavailable ?? files?.error}
        compactChains
        renderHeader={() => null}
        onToggleExpand={(node, expanded) => {
          setExpandedPaths((current) => {
            const next = new Set(current);
            if (expanded) next.add(node.path);
            else next.delete(node.path);
            return next;
          });
        }}
        onRequestExpand={(path) => {
          if (directoryErrors?.has(path)) void files?.retry(path);
        }}
        renderIcon={(node) => {
          if (node.type === 'file') return <FileIcon filename={node.name} size={12} />;
          if (node.type === 'symlink') return <Link2 size={12} />;
          return null;
        }}
        getRowState={(node) => ({ loadError: directoryErrors?.get(node.path) })}
      />
    </section>
  );
});
