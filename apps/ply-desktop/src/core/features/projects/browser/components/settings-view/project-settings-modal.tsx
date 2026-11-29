import { Button, Dialog } from '@ply/ui/react/primitives';
import { X } from 'lucide-react';
import { useState } from 'react';
import { useModalController, useOpenModal } from '@core/manifests/browser/modal-api';
import { defineModal } from '@core/primitives/modals/react';
import { useCloseGuard } from '@core/primitives/modals/react/use-close-guard';
import { SettingsPanel } from './settings-panel';

type EditState = 'clean' | 'dirty' | 'saving';

export function ProjectSettingsModal({ projectId }: { projectId: string }) {
  const modal = useModalController('projectSettingsModal');
  const confirm = useOpenModal('confirmActionModal');
  const [projectEdit, setProjectEdit] = useState<EditState>('clean');
  const [orchestrationEdit, setOrchestrationEdit] = useState<EditState>('clean');
  const saving = projectEdit === 'saving' || orchestrationEdit === 'saving';
  const dirty = projectEdit !== 'clean' || orchestrationEdit !== 'clean';
  useCloseGuard(dirty);

  async function close() {
    if (saving) return;
    if (dirty) {
      const discard = await confirm({
        title: '放弃未保存的设置？',
        description: '关闭后，本次未保存的修改将丢失。',
        confirmLabel: '放弃修改',
      });
      if (!discard.success) return;
    }
    modal.dismiss();
  }

  return (
    <>
      <div className="flex shrink-0 items-center justify-between gap-2 px-4 py-3">
        <Dialog.Title data-autofocus tabIndex={-1}>
          项目设置
        </Dialog.Title>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          icon
          aria-label="关闭项目设置"
          disabled={saving}
          onClick={() => void close()}
        >
          <X className="size-4" />
        </Button>
      </div>
      <Dialog.Body height="min(72dvh, 45rem)" className="min-w-0 overflow-y-auto">
        <SettingsPanel
          projectId={projectId}
          onProjectEditState={setProjectEdit}
          onOrchestrationEditState={setOrchestrationEdit}
        />
      </Dialog.Body>
    </>
  );
}

export const projectSettingsModal = defineModal<void>()({
  id: 'projectSettingsModal',
  component: ProjectSettingsModal,
  size: 'lg',
});
