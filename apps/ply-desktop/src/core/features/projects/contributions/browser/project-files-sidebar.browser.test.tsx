import { encodeResourceUri } from '@ply/core/primitives/path/api';
import { listingEntryKey, type FolderListing } from '@ply/core/runtimes/files/api';
import { ok } from '@ply/shared';
import { deferred } from '@ply/shared/testing';
import { defineContract } from '@ply/wire/rpc';
import { cell, expose } from '@ply/wire/state';
import { createTestWire } from '@ply/wire/testing';
import { observable, runInAction } from 'mobx';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { filesWireContract, type FilesListingKey } from '@core/features/files/api';
import { hostFileRefFromNativePath } from '@core/primitives/desktop-runtime/api';
import { ProjectFilesSidebar } from './project-files-sidebar';
import '@ply/ui/style.css';

const firstPath = '/project-a';
const secondPath = '/project-b';
const activeProjectId = observable.box('a');
const mock = vi.hoisted(() => ({
  getProjectStore: vi.fn(),
  getFilesClient: vi.fn(),
  openFile: vi.fn(),
}));

vi.mock('@core/primitives/navigation/browser/navigation-hooks', () => ({
  useCurrentViewParams: () => ({ params: { projectId: activeProjectId.get() } }),
}));
vi.mock('@core/features/projects/api/browser/stores/project-selectors', () => ({
  getProjectStore: mock.getProjectStore,
  asAvailableProject: (store: unknown) => store,
}));
vi.mock('@core/features/settings/api/browser/use-app-settings-key', () => ({
  useAppSettingsKey: () => ({ value: { treeExclude: ['ignored.txt'] } }),
}));
vi.mock('@core/features/files/api/browser/client', () => ({
  getFilesClient: mock.getFilesClient,
}));

function uri(path: string) {
  return encodeResourceUri(hostFileRefFromNativePath(path));
}

function listing(entries: Record<string, 'file' | 'directory'>): FolderListing {
  return {
    status: 'ready',
    entries: Object.fromEntries(
      Object.entries(entries).map(([name, kind]) => [listingEntryKey(name), { kind }])
    ),
  };
}

const listingContract = defineContract({ listing: filesWireContract.listing });
const readyHost = { state: { kind: 'ready', hostGeneration: 0 }, liveAction: { kind: 'enabled' } };
const projectWorkbench = { activeFilePath: null, openFile: mock.openFile };

vi.mock('@core/features/projects/contributions/project-stores', () => ({
  projectWorkbenchToken: Symbol('projects.workbench'),
}));

describe('project files in the left sidebar', () => {
  let host: HTMLDivElement;
  let root: Root;
  let disposeWire: (() => Promise<void>) | undefined;
  let keys: FilesListingKey[];
  let secondListing: ReturnType<typeof deferred<void>>;

  beforeEach(() => {
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement('div');
    Object.assign(host.style, { width: '320px', height: '280px', display: 'flex' });
    document.body.append(host);
    root = createRoot(host);
    mock.openFile.mockClear();
    runInAction(() => activeProjectId.set('a'));
    mock.getProjectStore.mockImplementation((id: string) => {
      if (id === 'a') {
        return {
          project: { type: 'local', id, path: firstPath, repositoryWorkspaceId: 'repo-workspace' },
          host: readyHost,
          get: () => projectWorkbench,
        };
      }
      if (id === 'b') {
        return {
          project: { type: 'local', id, path: secondPath, repositoryWorkspaceId: null },
          host: readyHost,
          get: () => projectWorkbench,
        };
      }
    });

    secondListing = deferred<void>();
    keys = [];
    const wire = createTestWire(
      listingContract,
      {
        listing: expose(
          filesWireContract.listing,
          {
            listing: async (key) => {
              keys.push(key);
              if (key.root === uri(firstPath)) {
                if (key.path === 'src') return cell(listing({ 'child.ts': 'file' }));
                return cell(
                  listing({ 'root-only.md': 'file', 'ignored.txt': 'file', src: 'directory' })
                );
              }
              if (key.root === uri(secondPath)) {
                await secondListing.promise;
                return cell(listing({ 'second-only.md': 'file' }));
              }
              throw new Error(`Unexpected listing root: ${key.root}`);
            },
          },
          { mutations: { refresh: async () => ok(undefined) } }
        ),
      },
      { validate: 'full' }
    );
    disposeWire = () => wire.dispose();
    mock.getFilesClient.mockResolvedValue(wire.client);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    secondListing.resolve();
    await disposeWire?.();
    disposeWire = undefined;
    host.remove();
  });

  async function render(projectId: string) {
    await act(async () => {
      runInAction(() => activeProjectId.set(projectId));
      root.render(<ProjectFilesSidebar />);
    });
  }

  async function waitForRow(name: string) {
    return vi.waitFor(async () => {
      await act(async () => {});
      const row = [...host.querySelectorAll('button')].find(
        (button) => button.textContent === name
      );
      expect(row).toBeDefined();
      return row!;
    });
  }

  it('lists the original directory and lazily expands its folders using the same root', async () => {
    await render('a');
    const file = await waitForRow('root-only.md');
    expect(keys).toEqual([{ root: uri(firstPath), path: '' }]);
    expect(host.textContent).not.toContain('ignored.txt');
    await act(async () => file.click());
    expect(mock.openFile).toHaveBeenCalledExactlyOnceWith(firstPath + '/root-only.md');

    const folder = await waitForRow('src');
    await act(async () => folder.click());
    await waitForRow('child.ts');
    expect(keys).toEqual([
      { root: uri(firstPath), path: '' },
      { root: uri(firstPath), path: 'src' },
    ]);
  });

  it('replaces the previous project immediately and supports a project without a repository workspace', async () => {
    await render('a');
    await waitForRow('root-only.md');

    await render('b');
    expect(host.textContent).not.toContain('root-only.md');
    expect(host.textContent).toContain('Loading files');

    secondListing.resolve();
    await waitForRow('second-only.md');
    expect(keys).toEqual([
      { root: uri(firstPath), path: '' },
      { root: uri(secondPath), path: '' },
    ]);

    await render('missing');
    expect(host.querySelector('[aria-label="项目文件"]')).toBeNull();
  });
});
