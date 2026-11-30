import { Button } from '@ply/ui/react/primitives';
import { useRef, useState } from 'react';
import { useAppSettingsKey } from '@core/features/settings/api/browser/use-app-settings-key';
import { getHostClient } from '@core/primitives/desktop-host/browser/host-client';

export function RequirementDocumentsDirectorySetting() {
  const { value, defaults, isLoading, isOverridden, updateAsync } =
    useAppSettingsKey('orchestration');
  const choosing = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function changeDirectory(reset: boolean) {
    if (!value || choosing.current) return;
    choosing.current = true;
    setBusy(true);
    setError('');
    try {
      const path = reset
        ? defaults?.requirementDocumentsDirectory
        : await (
            await getHostClient()
          ).openSelectDirectoryDialog({
            title: '选择需求文档保存目录',
            message: '请选择 Git 仓库和工作树之外的本机目录。',
            defaultPath: value.requirementDocumentsDirectory,
          });
      if (path) await updateAsync({ requirementDocumentsDirectory: path });
    } catch {
      setError('未能更新需求文档保存目录，请重试。');
    } finally {
      choosing.current = false;
      setBusy(false);
    }
  }

  return (
    <div className="space-y-2">
      <p className="text-sm font-medium">需求文档保存目录</p>
      <p className="text-sm text-foreground-muted">
        需求和技术文档的各个版本自动保存为独立的 Markdown 文件。请选择 Git
        仓库和工作树之外的目录；更改目录不会删除旧文件。
      </p>
      {value ? (
        <>
          <p className="text-sm break-all">{value.requirementDocumentsDirectory}</p>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => void changeDirectory(false)}
            >
              选择目录
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy || !isOverridden}
              onClick={() => void changeDirectory(true)}
            >
              恢复默认
            </Button>
          </div>
        </>
      ) : (
        <p className="text-sm text-foreground-muted" role={isLoading ? 'status' : 'alert'}>
          {isLoading ? '正在读取保存目录…' : '无法读取保存目录，请重新打开设置后重试。'}
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm">
          {error}
        </p>
      )}
    </div>
  );
}
