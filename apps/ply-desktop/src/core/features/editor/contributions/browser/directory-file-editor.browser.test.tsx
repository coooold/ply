import { encodeResourceUri, type HostFileRef } from '@ply/core/primitives/path/api';
import { err, ok } from '@ply/shared';
import { deferred } from '@ply/shared/testing';
import { observable, runInAction } from 'mobx';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  hostFileRefFromNativePath,
  hostPathFromNative,
} from '@core/primitives/desktop-runtime/api';
import { DirectoryFileEditor } from './directory-file-editor';

const mock = vi.hoisted(() => ({
  acquire: vi.fn(),
  save: vi.fn(),
  reloadFromDisk: vi.fn(),
  realPath: vi.fn(),
  openModal: vi.fn(),
  attach: vi.fn(),
  detach: vi.fn(),
  addCommand: vi.fn(),
  createEditor: vi.fn(),
}));

vi.mock('@core/features/editor/api/browser/open-file-store/open-file-store', () => ({
  openFileStore: {
    acquire: mock.acquire,
    save: mock.save,
    reloadFromDisk: mock.reloadFromDisk,
  },
}));
vi.mock('@core/features/files/api/browser/client', () => ({
  getFilesClient: async () => ({ fs: { realPath: mock.realPath } }),
}));
vi.mock('@core/manifests/browser/modal-api', () => ({ openModal: mock.openModal }));
vi.mock('@core/features/editor/browser/monaco/install-monaco-facet-binder', () => ({
  installMonacoFacetBinder: () => ({ attach: mock.attach, detach: mock.detach }),
}));
vi.mock('@core/features/editor/browser/monaco/monaco-bootstrap', () => ({
  monacoBootstrap: {
    setTheme: vi.fn(),
    getMonaco: () => ({
      editor: { create: mock.createEditor },
      KeyCode: { KeyS: 49 },
      KeyMod: { CtrlCmd: 2048 },
    }),
  },
}));
vi.mock('@core/features/editor/browser/renderers/activeCodeEditor', () => ({
  registerActiveCodeEditor: () => () => {},
}));
vi.mock('@core/primitives/theme/browser', () => ({
  useTheme: () => ({ effectiveTheme: 'dark' }),
}));

function uri(path: string) {
  return encodeResourceUri(hostFileRefFromNativePath(path));
}

describe('project directory file editor', () => {
  let host: HTMLDivElement;
  let root: Root;
  const onClose = vi.fn();
  const projectPath = '/projects/repo-alias';
  const selectedPath = `${projectPath}/README.md`;
  const canonicalPath = '/projects/repo/README.md';
  const handle = { onDidChange: () => () => {} };
  const entry = observable({
    status: { kind: 'ready' },
    dirty: true,
    readOnly: false,
    handleFor: () => handle,
  });

  beforeEach(() => {
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    vi.clearAllMocks();
    runInAction(() => (entry.dirty = true));
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    mock.realPath.mockImplementation(({ uri: input }) => {
      const canonical = new Map([
        [uri(projectPath), '/projects/repo'],
        [uri(selectedPath), canonicalPath],
        [uri(`${projectPath}/second.txt`), '/projects/repo/second.txt'],
        [uri(`${projectPath}/unsafe-link.md`), '/other/unsafe-target.md'],
      ]).get(input);
      if (!canonical) throw new Error('Unexpected path');
      return Promise.resolve(ok({ path: hostPathFromNative(canonical) }));
    });
    mock.acquire.mockImplementation((_ref: HostFileRef) => ({
      entry,
      release: vi.fn(),
    }));
    mock.createEditor.mockReturnValue({
      updateOptions: vi.fn(),
      addCommand: mock.addCommand,
      dispose: vi.fn(),
    });
    mock.save.mockImplementation(async () => {
      runInAction(() => (entry.dirty = false));
      return ok(undefined);
    });
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  async function render(path = selectedPath) {
    await act(async () => {
      root.render(<DirectoryFileEditor rootPath={projectPath} path={path} onClose={onClose} />);
    });
  }

  function button(label: string): HTMLButtonElement {
    const element = [...host.querySelectorAll('button')].find(
      (item) => item.getAttribute('aria-label') === label || item.textContent === label
    );
    if (!element) throw new Error(`Missing button: ${label}`);
    return element;
  }

  async function click(label: string) {
    await act(async () => button(label).click());
  }

  it('attaches and saves the canonical original file, not an alias or task worktree path', async () => {
    await render();

    const canonicalRef = hostFileRefFromNativePath(canonicalPath);
    expect(mock.acquire).toHaveBeenCalledWith(canonicalRef, { kind: 'buffer' });
    expect(mock.acquire).toHaveBeenCalledWith(canonicalRef, { kind: 'disk' });
    expect(mock.attach).toHaveBeenCalledTimes(1);
    await click('保存');

    expect(mock.save).toHaveBeenCalledExactlyOnceWith(entry);
    expect(button('保存').disabled).toBe(true);
    expect(onClose).not.toHaveBeenCalled();

    await act(async () => runInAction(() => (entry.dirty = true)));
    await act(async () => {
      const shortcutHandler = mock.addCommand.mock.calls.at(-1)?.[1];
      if (typeof shortcutHandler !== 'function') throw new Error('Missing save shortcut');
      shortcutHandler();
    });
    expect(mock.save).toHaveBeenCalledTimes(2);
  });

  it('rejects paths outside the project, including a symlink whose target resolves outside', async () => {
    await render('/other/file.md');
    expect(host.textContent).toContain('无法打开文件');
    expect(mock.realPath).not.toHaveBeenCalled();

    await render(`${projectPath}/unsafe-link.md`);
    expect(host.textContent).toContain('无法打开文件');
    expect(mock.acquire).not.toHaveBeenCalled();
  });

  it('offers overwrite on a save conflict without bypassing the normal write first', async () => {
    mock.save.mockResolvedValueOnce(err({ type: 'conflict' }));
    mock.openModal.mockResolvedValueOnce(ok(false));

    await render();
    await click('保存');
    expect(mock.openModal).toHaveBeenCalledExactlyOnceWith('conflictDialog', {
      filePath: selectedPath,
    });
    expect(mock.save.mock.calls).toEqual([[entry], [entry, { overwrite: true }]]);
  });

  it('does not discard changes or close the new selection when a close dialog outlives the old editor', async () => {
    const action = deferred<ReturnType<typeof ok<'discard'>>>();
    mock.openModal.mockReturnValueOnce(action.promise);
    await render();
    await click('关闭文件');
    expect(mock.openModal).toHaveBeenCalledExactlyOnceWith('unsavedChangesModal', {
      fileName: 'README.md',
    });

    await render(`${projectPath}/second.txt`);
    await act(async () => action.resolve(ok('discard')));

    expect(mock.reloadFromDisk).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(host.textContent).toContain('second.txt');
  });
});
