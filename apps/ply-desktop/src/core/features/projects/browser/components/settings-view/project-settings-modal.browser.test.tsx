import { Dialog } from '@ply/ui/react/primitives';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type * as ModalApi from '@core/manifests/browser/modal-api';
import { ModalHostTestProvider } from '@core/primitives/modals/react';
import type { ProjectSettingsFormProps } from './project-settings-form';
import { ProjectSettingsModal } from './project-settings-modal';

const mock = vi.hoisted(() => ({
  confirm: vi.fn(),
  dismiss: vi.fn(),
  guard: vi.fn(),
}));

vi.mock('@core/manifests/browser/modal-api', async (load) => ({
  ...(await load<typeof ModalApi>()),
  useOpenModal: () => mock.confirm,
}));

vi.mock('@core/features/projects/api/browser/stores/project-selectors', () => ({
  asAvailableProject: (project: unknown) => project,
  getProjectStore: () => ({}),
  getProjectSettingsStore: () => ({ domains: {}, configMigrations: [] }),
}));

vi.mock('@core/features/projects/contributions/browser/project-live-action-guard', () => ({
  getProjectLiveActionDisabledReason: () => null,
}));

vi.mock('./project-settings-form', () => ({
  ProjectSettingsForm: ({ projectId, onEditStateChange }: ProjectSettingsFormProps) => (
    <div>
      <output>{projectId}</output>
      <button onClick={() => onEditStateChange?.('dirty')}>edit config</button>
      <button onClick={() => onEditStateChange?.('saving')}>save config</button>
      <button onClick={() => onEditStateChange?.('clean')}>saved</button>
    </div>
  ),
}));

let host: HTMLElement, root: Root;

beforeEach(async () => {
  vi.clearAllMocks();
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () =>
    root.render(
      <Dialog.Root open>
        <ModalHostTestProvider
          id="projectSettingsModal"
          controller={{
            setCloseGuard: mock.guard,
            hasActiveCloseGuard: false,
            complete: vi.fn(),
            dismiss: mock.dismiss,
          }}
        >
          <ProjectSettingsModal projectId="project-from-header" />
        </ModalHostTestProvider>
      </Dialog.Root>
    )
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const close = () => host.querySelector<HTMLButtonElement>('[aria-label="关闭项目设置"]')!;
const click = (label: string) =>
  act(async () => {
    [...host.querySelectorAll('button')].find((b) => b.textContent === label)!.click();
  });

it('renders settings for the supplied project and closes a clean form directly', async () => {
  expect(host.querySelector('output')?.textContent).toBe('project-from-header');
  expect(host.querySelector('[data-autofocus]')?.textContent).toBe('项目设置');
  expect(Array.from(host.querySelectorAll('button'), (button) => button.textContent)).not.toContain(
    '任务编排'
  );
  await act(async () => close().click());
  expect(mock.confirm).not.toHaveBeenCalled();
  expect(mock.dismiss).toHaveBeenCalledOnce();
});

it('guards passive close and requires confirmation to discard unsaved changes', async () => {
  await click('edit config');
  expect(mock.guard).toHaveBeenLastCalledWith(true);
  mock.confirm.mockResolvedValueOnce({ success: false }).mockResolvedValueOnce({ success: true });
  await act(async () => close().click());
  expect(mock.dismiss).not.toHaveBeenCalled();
  await act(async () => close().click());
  expect(mock.dismiss).toHaveBeenCalledOnce();
});

it('blocks dismissal during writes and re-enables it after saving', async () => {
  await click('save config');
  expect(mock.guard).toHaveBeenLastCalledWith(true);
  expect(close().disabled).toBe(true);
  await click('saved');
  expect(mock.guard).toHaveBeenLastCalledWith(false);
  expect(close().disabled).toBe(false);
});
