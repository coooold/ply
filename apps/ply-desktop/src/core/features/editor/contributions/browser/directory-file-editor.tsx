import { encodeResourceUri, hostFileRef, type HostFileRef } from '@ply/core/primitives/path/api';
import { EmptyState } from '@ply/ui/react/components';
import { Button, Spinner, toast } from '@ply/ui/react/primitives';
import { Save, X } from 'lucide-react';
import { autorun } from 'mobx';
import { observer } from 'mobx-react-lite';
import type { editor as monacoEditor } from 'monaco-editor';
import { useEffect, useRef, useState } from 'react';
import { encodeFacetUri } from '@core/features/editor/api/browser/facet-binder/facet-uri';
import {
  openFileStore,
  type OpenFileEntry,
} from '@core/features/editor/api/browser/open-file-store/open-file-store';
import { FileTabResource } from '@core/features/editor/api/browser/task-editor/stores/file-tab-resource';
import { installMonacoFacetBinder } from '@core/features/editor/browser/monaco/install-monaco-facet-binder';
import { monacoBootstrap } from '@core/features/editor/browser/monaco/monaco-bootstrap';
import {
  addMonacoKeyboardShortcuts,
  configureMonacoEditor,
} from '@core/features/editor/browser/monaco/monaco-config';
import { registerActiveCodeEditor } from '@core/features/editor/browser/renderers/activeCodeEditor';
import { DEFAULT_EDITOR_OPTIONS } from '@core/features/editor/browser/renderers/utils';
import { FileContentPreview } from '@core/features/editor/browser/task-editor/file-content-preview';
import { FILE_CONTENT_TYPES } from '@core/features/editor/browser/task-editor/file-content-types';
import { FileStatusPlaceholder } from '@core/features/editor/browser/task-editor/file-status-placeholder';
import { getFilesClient } from '@core/features/files/api/browser/client';
import { openModal } from '@core/manifests/browser/modal-api';
import {
  hostFileRefFromNativePath,
  nativePathFromHost,
  relativePathWithin,
} from '@core/primitives/desktop-runtime/api';
import { useTheme } from '@core/primitives/theme/browser';

const BUFFER = { kind: 'buffer' } as const;

interface DirectoryFileEditorProps {
  rootPath: string;
  path: string;
  unavailableReason?: string | null;
  onClose(): void;
}

type DirectoryFileState =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; resource: FileTabResource };

async function directoryFileRef(rootPath: string, path: string): Promise<HostFileRef> {
  const rootRef = hostFileRefFromNativePath(rootPath);
  const ref = hostFileRefFromNativePath(path);
  if (!relativePathWithin(rootRef.path, ref.path)) throw new Error('请选择项目中的文件。');

  // Allow an alias for the project root but reject a symlink that points outside it.
  const { fs } = await getFilesClient();
  const [root, file] = await Promise.all([
    fs.realPath({ uri: encodeResourceUri(rootRef) }),
    fs.realPath({ uri: encodeResourceUri(ref) }),
  ]);
  if (!root.success || !file.success) throw new Error('无法读取文件路径。');
  if (!relativePathWithin(root.data.path, file.data.path)) {
    throw new Error('请选择项目中的文件。');
  }
  return hostFileRef(ref.host, file.data.path);
}

export function DirectoryFileEditor(props: DirectoryFileEditorProps) {
  return <DirectoryFileSession key={JSON.stringify([props.rootPath, props.path])} {...props} />;
}

const DirectoryFileSession = observer(function DirectoryFileSession({
  rootPath,
  path,
  unavailableReason,
  onClose,
}: DirectoryFileEditorProps) {
  const [state, setState] = useState<DirectoryFileState>({ kind: 'loading' });
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const mounted = useRef(false);
  const unavailableRef = useRef(unavailableReason);
  unavailableRef.current = unavailableReason;
  const fileName = path.split('/').pop() ?? path;
  const rootPrefix = rootPath.endsWith('/') ? rootPath : `${rootPath}/`;
  const displayPath = path.startsWith(rootPrefix) ? path.slice(rootPrefix.length) : fileName;

  useEffect(() => {
    mounted.current = true;
    let cancelled = false;
    let resource: FileTabResource | undefined;
    void directoryFileRef(rootPath, path)
      .then((ref) => {
        if (cancelled) return;
        installMonacoFacetBinder();
        resource = new FileTabResource({ path: nativePathFromHost(ref.path) }, { ref });
        setState({ kind: 'ready', resource });
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setState({
            kind: 'error',
            message: error instanceof Error ? error.message : '无法读取文件路径。',
          });
        }
      });
    return () => {
      cancelled = true;
      mounted.current = false;
      resource?.dispose();
    };
  }, [path, rootPath]);

  const resource = state.kind === 'ready' ? state.resource : null;
  const entry = resource?.entry;
  const editable = resource ? FILE_CONTENT_TYPES[resource.fileKind].editable : false;
  const ready = resource?.contentStatus.kind === 'ready';
  const canSave = Boolean(
    editable && ready && entry?.dirty && !entry.readOnly && !unavailableReason
  );

  function startAction(action: () => Promise<void>) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    void action()
      .catch((error: unknown) => {
        if (mounted.current) {
          toast.error('无法保存文件', {
            description: error instanceof Error ? error.message : undefined,
          });
        }
      })
      .finally(() => {
        busyRef.current = false;
        if (mounted.current) setBusy(false);
      });
  }

  function canWrite(file: OpenFileEntry): boolean {
    return !unavailableRef.current && !file.readOnly && resource?.contentStatus.kind === 'ready';
  }

  async function saveEntry(file: OpenFileEntry): Promise<boolean> {
    if (!file.dirty) return true;
    if (!canWrite(file)) {
      toast.error('文件尚未保存，已保持打开', {
        description: unavailableRef.current ?? undefined,
      });
      return false;
    }
    const saved = await openFileStore.save(file);
    if (!mounted.current) return false;
    if (saved.success) return !file.dirty;
    if (saved.error.type === 'conflict') {
      const outcome = await openModal('conflictDialog', { filePath: path });
      if (!mounted.current || !outcome.success) return false;
      if (outcome.data) {
        openFileStore.reloadFromDisk(file);
        return !file.dirty;
      }
      if (!canWrite(file)) return false;
      const overwrite = await openFileStore.save(file, { overwrite: true });
      if (!overwrite.success && mounted.current) toast.error('无法保存文件');
      return overwrite.success && !file.dirty;
    }
    toast.error('无法保存文件', {
      description: saved.error.type === 'write-failed' ? saved.error.message : undefined,
    });
    return false;
  }

  const save = () => {
    if (editable && entry?.dirty && canWrite(entry)) {
      startAction(async () => void (await saveEntry(entry)));
    }
  };

  const close = () => {
    if (!entry?.dirty) {
      onClose();
      return;
    }
    startAction(async () => {
      const outcome = await openModal('unsavedChangesModal', { fileName });
      if (!mounted.current || !outcome.success) return;
      if (outcome.data === 'discard') openFileStore.reloadFromDisk(entry);
      else if (!(await saveEntry(entry))) return;
      if (mounted.current && !entry.dirty) onClose();
    });
  };

  return (
    <section aria-label="项目文件编辑器" className="flex h-full min-h-0 min-w-0 flex-col">
      <div className="flex shrink-0 items-center gap-2 px-3 py-1">
        <span className="min-w-0 flex-1 truncate text-sm" title={path}>
          {displayPath}
          {entry?.dirty && <span aria-label="未保存"> •</span>}
        </span>
        {editable && (
          <Button variant="ghost" size="sm" disabled={!canSave || busy} onClick={save}>
            <Save aria-hidden="true" className="size-3.5" />
            保存
          </Button>
        )}
        <Button variant="ghost" size="sm" aria-label="关闭文件" disabled={busy} onClick={close}>
          <X aria-hidden="true" className="size-4" />
        </Button>
      </div>
      {unavailableReason && (
        <div role="note" className="px-3 py-1 text-xs text-foreground-muted">
          {unavailableReason}
        </div>
      )}
      <div className="relative min-h-0 flex-1 overflow-hidden">
        {state.kind === 'loading' ? (
          <div className="flex h-full items-center justify-center gap-2 text-xs">
            <Spinner size="sm" />
            正在加载文件…
          </div>
        ) : state.kind === 'error' ? (
          <EmptyState label="无法打开文件" description={state.message} />
        ) : !ready ? (
          <FileStatusPlaceholder resource={state.resource} />
        ) : editable ? (
          <DirectorySourceEditor
            resource={state.resource}
            readOnly={Boolean(unavailableReason || busy || state.resource.readOnly)}
            onSave={save}
          />
        ) : FILE_CONTENT_TYPES[state.resource.fileKind].Preview ? (
          <FileContentPreview tab={state.resource} />
        ) : (
          <EmptyState label="此文件类型无法编辑" />
        )}
      </div>
    </section>
  );
});

function DirectorySourceEditor({
  resource,
  readOnly,
  onSave,
}: {
  resource: FileTabResource;
  readOnly: boolean;
  onSave(): void;
}) {
  const host = useRef<HTMLDivElement | null>(null);
  const { effectiveTheme } = useTheme();
  const onSaveRef = useRef(onSave);
  onSaveRef.current = onSave;
  const readOnlyRef = useRef(readOnly);
  readOnlyRef.current = readOnly;
  const editor = useRef<monacoEditor.IStandaloneCodeEditor | null>(null);

  useEffect(() => {
    monacoBootstrap.setTheme(effectiveTheme);
  }, [effectiveTheme]);

  useEffect(() => {
    const m = monacoBootstrap.getMonaco();
    if (!m || !host.current || !resource.ref) return;
    const uri = encodeFacetUri(resource.ref, BUFFER);
    const binder = installMonacoFacetBinder();
    const instance = m.editor.create(host.current, { ...DEFAULT_EDITOR_OPTIONS, model: null });
    editor.current = instance;
    configureMonacoEditor(instance);
    addMonacoKeyboardShortcuts(instance, m, { onSave: () => onSaveRef.current() });
    const unregisterEditor = registerActiveCodeEditor(instance);
    let attached = resource.entry?.handleFor(BUFFER);
    if (attached) binder.attach(instance, uri);
    const stop = autorun(() => {
      const handle = resource.entry?.handleFor(BUFFER);
      if (handle !== attached) {
        if (handle) binder.attach(instance, uri, attached ? uri : undefined);
        else binder.detach(instance, uri);
        attached = handle;
      }
      // The binder also applies disk read-only metadata. Preserve additional
      // UI restrictions when that metadata changes.
      const fileReadOnly = resource.readOnly;
      instance.updateOptions({ readOnly: readOnlyRef.current || fileReadOnly });
    });
    return () => {
      stop();
      unregisterEditor();
      binder.detach(instance, uri);
      instance.dispose();
      editor.current = null;
    };
  }, [resource]);

  useEffect(() => {
    editor.current?.updateOptions({ readOnly });
  }, [readOnly]);

  return <div ref={host} className="absolute inset-0" />;
}
