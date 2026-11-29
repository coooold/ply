import '@tooling/vitest/desktop-styles';
import { encodeResourceUri, type HostFileRef } from '@ply/core/primitives/path/api';
import { err, ok } from '@ply/shared';
import { Toaster, toast } from '@ply/ui/react/primitives';
import { observable, runInAction } from 'mobx';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectHostAccess } from '@core/features/projects/api/browser/stores/project-context';
import { WorkbenchPaneLayout } from '@core/features/workbench/contributions/browser/tabs/workbench-pane-layout';
import {
  hostFileRefFromNativePath,
  hostPathFromNative,
} from '@core/primitives/desktop-runtime/api';
import type {
  TabBarItemProps,
  TabEntry,
  TabHandle,
  TabViewContext,
} from '@core/primitives/workbench-shell/browser/tabs/core/tab-provider';
import { ProjectWorkbench } from './project-workbench';

const mock = vi.hoisted(() => ({
  acquire: vi.fn(),
  save: vi.fn(),
  reloadFromDisk: vi.fn(),
  realPath: vi.fn(),
  openModal: vi.fn(),
  attach: vi.fn(),
  addCommand: vi.fn(),
  acpInitialize: vi.fn(),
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
vi.mock('@core/manifests/browser/modal-api', () => ({
  openModal: mock.openModal,
  useOpenModal: (modal: string) => (props: unknown) => mock.openModal(modal, props),
}));
vi.mock('@core/manifests/browser/project-availability-ui', () => ({
  projectAvailabilityUi: {
    getLiveActionDisabledReason: () => (isHostOffline.get() ? '主机不可用' : undefined),
  },
}));
vi.mock('@core/features/editor/browser/monaco/install-monaco-facet-binder', () => ({
  installMonacoFacetBinder: () => ({ attach: mock.attach, detach: vi.fn() }),
}));
vi.mock('@core/features/editor/browser/monaco/monaco-bootstrap', () => ({
  monacoBootstrap: {
    setTheme: vi.fn(),
    getMonaco: () => ({
      editor: {
        create: () => ({
          updateOptions: vi.fn(),
          addCommand: mock.addCommand,
          onDidFocusEditorWidget: () => ({ dispose: vi.fn() }),
          layout: vi.fn(),
          getModel: () => null,
          dispose: vi.fn(),
        }),
      },
      KeyCode: { KeyS: 49 },
      KeyMod: { CtrlCmd: 2048, Shift: 1024 },
    }),
  },
}));
vi.mock('@core/features/editor/browser/renderers/activeCodeEditor', () => ({
  registerActiveCodeEditor: () => () => {},
}));
vi.mock('@core/primitives/theme/browser', () => ({
  useTheme: () => ({ effectiveTheme: 'dark' }),
}));
vi.mock('@core/features/conversations/api/browser/stores/conversation-registry', () => ({
  conversationRegistry: {
    acquireProject: () => ({ conversations: new Map() }),
    releaseProject: vi.fn(),
  },
}));
vi.mock('@core/features/conversations/browser/acp/acp-chat-resource-manager', () => ({
  releaseProjectAcpChatResourceManager: vi.fn(),
}));
vi.mock('@core/features/conversations/browser/acp/acp-chat-tab-provider', () => ({
  acpChatTabProvider: {
    kind: 'acp-chat',
    mount: 'single',
    resourceKey: ({ conversationId }: { conversationId: string }) => conversationId,
    onBeforeOpen: ({ conversationId }: { conversationId: string }) => ({ conversationId }),
    initialize: (entry: TabEntry, handle: TabHandle, context: TabViewContext) => {
      mock.acpInitialize(entry, handle, context);
      return { dispose() {} };
    },
    dispose: vi.fn(),
    TabBarItem: ({ tab, host }: TabBarItemProps<{ dispose(): void }>) => (
      <button type="button" onClick={() => host.setActiveTab(tab.tabId)}>
        项目对话
      </button>
    ),
    TabContent: () => <div>项目对话内容</div>,
  },
}));

function uri(path: string) {
  return encodeResourceUri(hostFileRefFromNativePath(path));
}

const isHostOffline = observable.box(false);
const projectPath = '/projects/root-alias';
const realProjectPath = '/projects/root';
const fileName = 'first.txt';
const secondName = 'second.txt';
const filePath = `${projectPath}/${fileName}`;
const secondPath = `${projectPath}/${secondName}`;
const canonicalFilePath = `${realProjectPath}/${fileName}`;

function createWorkbench(path: string, id: string) {
  const host: ProjectHostAccess = {
    get state(): ProjectHostAccess['state'] {
      return isHostOffline.get()
        ? { kind: 'degraded', situation: 'offline', recovery: 'automatic' }
        : { kind: 'ready', hostGeneration: 0 };
    },
    get liveAction(): ProjectHostAccess['liveAction'] {
      const state = this.state;
      return state.kind === 'ready' ? { kind: 'enabled' } : { kind: 'disabled', state };
    },
    observe: () => {
      throw new Error('Unexpected host observation');
    },
    requireLive: () => ok(undefined),
    recover: async () => ok(undefined),
  };

  return new ProjectWorkbench(
    {
      type: 'local',
      id,
      name: id,
      path,
      baseRef: null,
      repositoryWorkspaceId: null,
      createdAt: '',
      updatedAt: '',
    },
    host
  );
}

function createFileEntry() {
  const handle = { onDidChange: () => () => {}, getText: () => 'example' };
  return observable({
    status: { kind: 'ready' },
    dirty: false,
    readOnly: false,
    conflicted: false,
    handleFor: () => handle,
  });
}

describe('project root workbench', () => {
  let host: HTMLDivElement;
  let root: Root;
  let workbench: ProjectWorkbench;
  let firstEntry: ReturnType<typeof createFileEntry>;
  let secondEntry: ReturnType<typeof createFileEntry>;

  beforeEach(async () => {
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    vi.clearAllMocks();
    runInAction(() => isHostOffline.set(false));
    firstEntry = createFileEntry();
    secondEntry = createFileEntry();
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    mock.acquire.mockImplementation((ref: HostFileRef) => ({
      entry: encodeResourceUri(ref) === uri(canonicalFilePath) ? firstEntry : secondEntry,
      release: vi.fn(),
    }));
    mock.realPath.mockImplementation(({ uri: input }: { uri: string }) => {
      const canonical = new Map<string, string>([
        [uri(projectPath), realProjectPath],
        [uri(filePath), canonicalFilePath],
        [uri(secondPath), `${realProjectPath}/${secondName}`],
        [uri(`${projectPath}/external.txt`), '/unrelated/external.txt'],
        [uri('/projects/other'), '/projects/other'],
        [uri('/projects/other/first.txt'), '/projects/other/first.txt'],
      ]).get(input);
      if (!canonical) throw new Error(`Unexpected path: ${input}`);
      return Promise.resolve(ok({ path: hostPathFromNative(canonical) }));
    });
    mock.save.mockImplementation(async (entry: typeof firstEntry) => {
      runInAction(() => (entry.dirty = false));
      return ok(undefined);
    });
    mock.reloadFromDisk.mockImplementation((entry: typeof firstEntry) => {
      runInAction(() => (entry.dirty = false));
    });
    workbench = createWorkbench(projectPath, 'project-one');
    await act(async () => {
      workbench.setViewActive(true);
      root.render(
        <>
          <WorkbenchPaneLayout paneLayout={workbench.paneLayout} storage={workbench.storage} />
          <Toaster />
        </>
      );
    });
  });

  afterEach(async () => {
    await act(async () => {
      toast.dismiss();
      root.unmount();
    });
    workbench.dispose();
    host.remove();
  });

  function button(label: string) {
    const target = [...host.querySelectorAll('button')].find(
      (item) => item.getAttribute('aria-label') === label || item.textContent === label
    );
    if (!target) throw new Error(`Missing button: ${label}`);
    return target;
  }

  it('uses the shared tab strip for both files and a task-independent conversation', async () => {
    await act(async () => {
      await workbench.openFile(filePath);
      await workbench.openFile(secondPath);
      await workbench.openFile(filePath);
    });
    expect(workbench.paneLayout.focusedPane.resolvedTabs).toHaveLength(2);
    expect(workbench.activeFilePath).toBe(filePath);
    expect(host.textContent).toContain(fileName);
    expect(host.textContent).toContain(secondName);

    await act(async () => workbench.openConversation('conversation-1'));
    expect(button('项目对话')).toBeTruthy();
    expect(mock.acpInitialize.mock.calls[0]?.[2]).toMatchObject({
      projectId: 'project-one',
      taskId: null,
      workspacePath: projectPath,
    });
    expect(workbench.activeFilePath).toBeNull();
    await act(async () => workbench.openFile(secondPath));
    expect(workbench.activeFilePath).toBe(secondPath);
    expect(workbench.paneLayout.focusedPane.resolvedTabs.map(({ kind }) => kind)).toEqual([
      'file',
      'file',
      'acp-chat',
    ]);
  });

  it('opens and saves the canonical project file with the shared editor and shortcut', async () => {
    await act(async () => workbench.openFile(filePath));
    const canonical = hostFileRefFromNativePath(canonicalFilePath);
    expect(mock.acquire).toHaveBeenCalledWith(canonical, { kind: 'buffer' });
    expect(mock.acquire).toHaveBeenCalledWith(canonical, { kind: 'disk' });
    expect(mock.attach).toHaveBeenCalled();
    expect(button('保存').disabled).toBe(true);

    await act(async () => runInAction(() => (firstEntry.dirty = true)));
    await act(async () => button('保存').click());
    expect(mock.save).toHaveBeenCalledExactlyOnceWith(firstEntry);
    expect(button('保存').disabled).toBe(true);

    await act(async () => {
      runInAction(() => (firstEntry.dirty = true));
      const save = mock.addCommand.mock.calls.find(([key]) => key === (2048 | 49))?.[1];
      if (typeof save !== 'function') throw new Error('Missing save shortcut');
      save();
    });
    expect(mock.save.mock.calls).toEqual([[firstEntry], [firstEntry]]);
  });

  it('does not replace an open tab or load a symlink that resolves outside the project', async () => {
    await act(async () => workbench.openFile(filePath));
    mock.realPath.mockClear();
    mock.acquire.mockClear();
    await act(async () => workbench.openFile('/unrelated/external.txt'));
    expect(mock.realPath).not.toHaveBeenCalled();
    await act(async () => workbench.openFile(`${projectPath}/external.txt`));
    expect(mock.realPath).toHaveBeenCalledWith({ uri: uri(`${projectPath}/external.txt`) });
    expect(mock.acquire).not.toHaveBeenCalled();
    expect(workbench.activeFilePath).toBe(filePath);
    expect(workbench.paneLayout.focusedPane.resolvedTabs).toHaveLength(1);
  });

  it('routes save conflicts and unsaved tab closure through the shared dialogs', async () => {
    await act(async () => workbench.openFile(filePath));
    const pane = workbench.paneLayout.focusedPane;
    await act(async () => runInAction(() => (firstEntry.dirty = true)));

    mock.save.mockResolvedValueOnce(err({ type: 'conflict' }));
    mock.openModal.mockResolvedValueOnce(ok(false));
    await act(async () => button('保存').click());
    expect(mock.openModal).toHaveBeenCalledWith('conflictDialog', { filePath });
    expect(mock.save.mock.calls).toEqual([[firstEntry], [firstEntry, { overwrite: true }]]);

    await act(async () => runInAction(() => (firstEntry.dirty = true)));
    mock.openModal.mockResolvedValueOnce(err({ type: 'cancelled' }));
    await act(async () => pane.closeActiveTab());
    expect(mock.openModal).toHaveBeenLastCalledWith('unsavedChangesModal', { fileName });
    expect(workbench.activeFilePath).toBe(filePath);
  });

  it('lets the user discard a dirty tab without attempting a save while the host is offline', async () => {
    await act(async () => workbench.openFile(filePath));
    await act(async () =>
      runInAction(() => {
        firstEntry.dirty = true;
        isHostOffline.set(true);
      })
    );
    expect(button('保存').disabled).toBe(true);

    mock.openModal.mockResolvedValueOnce(ok('discard'));
    await act(async () => workbench.paneLayout.focusedPane.closeActiveTab());

    expect(mock.openModal).toHaveBeenCalledExactlyOnceWith('unsavedChangesModal', { fileName });
    expect(mock.save).not.toHaveBeenCalled();
    expect(mock.reloadFromDisk).toHaveBeenCalledExactlyOnceWith(firstEntry);
    expect(workbench.hasTabs).toBe(false);
  });

  it('keeps the dirty tab open and displays the error when saving fails', async () => {
    await act(async () => workbench.openFile(filePath));
    await act(async () => runInAction(() => (firstEntry.dirty = true)));
    mock.save.mockResolvedValueOnce(err({ type: 'write-failed', message: '磁盘不可写' }));

    await act(async () => button('保存').click());
    await vi.waitFor(() => {
      expect(host.textContent).toContain('无法保存文件');
      expect(host.textContent).toContain('磁盘不可写');
    });

    expect(firstEntry.dirty).toBe(true);
    expect(workbench.activeFilePath).toBe(filePath);
    expect(button('保存').disabled).toBe(false);
  });

  it('keeps same-name files and tabs isolated between projects', async () => {
    const otherWorkbench = createWorkbench('/projects/other', 'project-two');
    try {
      await act(async () => {
        await workbench.openFile(filePath);
        await otherWorkbench.openFile(fileName);
        await workbench.openFile(secondPath);
      });

      expect(workbench.activeFilePath).toBe(secondPath);
      expect(otherWorkbench.activeFilePath).toBe('/projects/other/first.txt');
      expect(otherWorkbench.paneLayout.focusedPane.resolvedTabs).toHaveLength(1);
    } finally {
      otherWorkbench.dispose();
    }
  });
});
