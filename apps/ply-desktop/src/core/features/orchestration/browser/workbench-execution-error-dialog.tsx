import { Button, Dialog } from '@ply/ui/react/primitives';
import { openModal } from '@core/manifests/browser/modal-api';

export function WorkbenchExecutionErrorDialog({
  failure,
  dismiss,
  retryDocument,
  savingDraft = false,
}: {
  failure: { message: string; code?: string };
  dismiss: () => void;
  retryDocument?: { run: () => void; busy: boolean; hint?: string };
  savingDraft?: boolean;
}) {
  return (
    <Dialog.Root open onOpenChange={(open) => !open && dismiss()}>
      <Dialog.Content size="xs">
        <Dialog.Header showCloseButton={false}>
          <Dialog.Title>{retryDocument || savingDraft ? '保存失败' : '执行失败'}</Dialog.Title>
        </Dialog.Header>
        <Dialog.Body>
          <Dialog.Description className="wrap-anywhere whitespace-pre-wrap">
            {failure.message}
            {failure.code && `（${failure.code}）`}
          </Dialog.Description>
          <p className="mt-2 text-sm text-foreground-muted">
            {retryDocument
              ? (retryDocument.hint ?? '请检查需求文档保存目录是否可写，再重试。')
              : savingDraft
                ? '请检查工作区连接后重试。'
                : '可在「设置 → 常规 → 通用 Agent 任务」测试当前配置，再回到这里重试。'}
          </p>
        </Dialog.Body>
        <Dialog.Footer>
          <Dialog.Close render={<Button variant="secondary" />}>知道了</Dialog.Close>
          {retryDocument ? (
            <Button disabled={retryDocument.busy} onClick={retryDocument.run}>
              重试保存
            </Button>
          ) : (
            !savingDraft && (
              <Button
                onClick={() => {
                  dismiss();
                  void openModal('settingsModal', { tab: 'general' });
                }}
              >
                前往设置
              </Button>
            )
          )}
        </Dialog.Footer>
      </Dialog.Content>
    </Dialog.Root>
  );
}
