import { Button, Checkbox, Dialog } from '@ply/ui/react/primitives';
import { useId, useRef, useState } from 'react';
import { useModalController } from '@core/manifests/browser/modal-api';
import { ConfirmButton } from '@core/primitives/keybindings/browser/confirm-button';
import { defineModal } from '@core/primitives/modals/react';
import { useCloseGuard } from '@core/primitives/modals/react/use-close-guard';

function DeleteRequirementModal({
  title,
  onDelete,
}: {
  title: string;
  onDelete: (deleteWorktrees: boolean) => Promise<void>;
}) {
  const { complete, dismiss } = useModalController('deleteRequirementModal');
  const [deleteWorktrees, setDeleteWorktrees] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [error, setError] = useState<string>();
  const deleting = useRef(false);
  const warningId = useId();
  useCloseGuard(isDeleting);

  async function confirmDelete() {
    if (deleting.current) return;
    deleting.current = true;
    setIsDeleting(true);
    setError(undefined);
    try {
      await onDelete(deleteWorktrees);
      complete();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '无法删除需求，请重试。');
      deleting.current = false;
      setIsDeleting(false);
    }
  }

  return (
    <>
      <Dialog.Header showCloseButton={false}>
        <Dialog.Title>删除需求</Dialog.Title>
      </Dialog.Header>
      <Dialog.Body className="flex flex-col gap-3 pt-0">
        <Dialog.Description className="text-sm wrap-anywhere text-foreground-muted">
          将永久删除「{title}」。此操作无法撤销。
        </Dialog.Description>
        <div className="space-y-1">
          <label className="flex cursor-pointer items-center gap-2 text-sm">
            <Checkbox
              checked={deleteWorktrees}
              onCheckedChange={(checked) => setDeleteWorktrees(Boolean(checked))}
              disabled={isDeleting}
              aria-describedby={deleteWorktrees ? warningId : undefined}
            />
            删除所有关联工作树和本地分支
          </label>
          {deleteWorktrees && (
            <p id={warningId} className="pl-6 text-xs text-foreground-warning">
              同时移除专属需求任务和本地交付分支，保留会话记录。未提交的更改和未推送的提交可能丢失，不会删除远端分支。
            </p>
          )}
        </div>
        {error && (
          <p role="alert" className="text-sm wrap-anywhere text-foreground-destructive">
            {error}
          </p>
        )}
      </Dialog.Body>
      <Dialog.Footer>
        <Button variant="secondary" onClick={dismiss} disabled={isDeleting}>
          取消
        </Button>
        <ConfirmButton
          variant="destructive"
          onClick={() => void confirmDelete()}
          disabled={isDeleting}
        >
          {isDeleting ? '正在删除…' : '删除需求'}
        </ConfirmButton>
      </Dialog.Footer>
    </>
  );
}

export const deleteRequirementModal = defineModal()({
  id: 'deleteRequirementModal',
  component: DeleteRequirementModal,
  size: 'xs',
});
