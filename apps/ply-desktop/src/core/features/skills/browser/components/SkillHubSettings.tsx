import { DEFAULT_SKILL_HUB_URL } from '@ply/builtin-skills';
import { Button, Field, Input } from '@ply/ui/react/primitives';
import { useId, useState, type FormEvent } from 'react';
import type { SkillHubState } from '@core/features/skills/api/skill-hub';
import type { UseRemoteModelStateResult } from '@core/primitives/wire/browser/use-remote-model-state';
import { getSkillsClient } from '../client';

type Operation = 'save' | 'check';

export function SkillHubSettings({ model }: { model: UseRemoteModelStateResult<SkillHubState> }) {
  const inputId = useId();
  const helpId = useId();
  const statusId = useId();
  const state = model.value;
  const url = state?.url ?? DEFAULT_SKILL_HUB_URL;
  const [edit, setEdit] = useState<{ url: string; draft: string }>();
  const [pending, setPending] = useState<Operation>();
  const [error, setError] = useState<{ operation: Operation; message: string }>();
  const draft = edit?.url === url ? edit.draft : url;
  const dirty = (draft.trim() || DEFAULT_SKILL_HUB_URL) !== url;
  const checking = pending === 'check' || state?.status === 'checking';
  const saveError = error?.operation === 'save' ? error.message : undefined;
  const checkError = error?.operation === 'check' ? error.message : state?.error;
  const unavailable = !state && (model.isLoading || Boolean(model.error));
  const cannotSave = unavailable || pending !== undefined || !dirty;
  const cannotCheck = unavailable || pending !== undefined || checking || dirty;

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (cannotSave) return;
    setPending('save');
    setError(undefined);
    try {
      const result = await (await getSkillsClient()).configureSkillHub({ url: draft.trim() });
      if (result.success) setEdit({ url, draft: result.data.url });
      else setError({ operation: 'save', message: result.error.message });
    } catch {
      setError({ operation: 'save', message: '请重试。' });
    } finally {
      setPending(undefined);
    }
  }

  async function check() {
    if (cannotCheck) return;
    setPending('check');
    setError(undefined);
    try {
      const result = await (await getSkillsClient()).updateSkillHub();
      if (!result.success) setError({ operation: 'check', message: result.error.message });
    } catch {
      setError({ operation: 'check', message: '请检查网络或仓库访问权限后重试。' });
    } finally {
      setPending(undefined);
    }
  }

  let message: string;
  let isError = false;
  if (model.isLoading) {
    message = '正在读取 SkillHub 设置…';
  } else if (pending === 'save') {
    message = '正在保存地址…';
  } else if (saveError) {
    message = `未能保存地址：${saveError}`;
    isError = true;
  } else if (checking) {
    message = '正在检查 SkillHub 更新…';
  } else if (checkError || state?.status === 'error') {
    message = `检查更新失败：${checkError ?? '请重试。'}`;
    if (state?.revision) message += ' 仍在使用上次同步的技能。';
    isError = true;
  } else if (model.error) {
    message = '无法读取 SkillHub 状态，请重新打开技能设置。';
    isError = true;
  } else if (state?.status === 'ready') {
    message = `已同步 ${state.skills.length} 项技能。`;
    if (state.revision) message += ` 当前版本：${state.revision.slice(0, 7)}。`;
  } else {
    message = '尚未同步技能。';
  }

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <form className="min-w-0" onSubmit={(event) => void save(event)}>
        <Field.Root invalid={Boolean(saveError)}>
          <Field.Label htmlFor={inputId}>SkillHub Git 地址</Field.Label>
          <Field.Description id={helpId}>
            支持 SSH 和 HTTPS，留空保存可恢复默认地址。仅使用可信仓库，技能会提供给 Agent。
          </Field.Description>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <div className="min-w-0 grow basis-56 rounded-(--em-radius-md) bg-background-secondary focus-within:outline-2 focus-within:outline-border-primary">
              <Input
                id={inputId}
                bare
                value={draft}
                placeholder={DEFAULT_SKILL_HUB_URL}
                aria-describedby={helpId}
                aria-invalid={saveError ? true : undefined}
                aria-errormessage={saveError ? statusId : undefined}
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                disabled={unavailable || pending === 'save'}
                onChange={(event) => {
                  setEdit({ url, draft: event.target.value });
                  setError(undefined);
                }}
              />
            </div>
            <Button type="submit" size="sm" variant="primary" disabled={cannotSave}>
              保存
            </Button>
          </div>
        </Field.Root>
      </form>
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
        <div className="flex min-w-0 grow basis-48 flex-col gap-1">
          <Field.Root>
            <span className="text-sm font-medium text-foreground">同步状态</span>
            <Field.Description>
              <span
                id={statusId}
                role="status"
                className={`block wrap-anywhere ${isError ? 'text-destructive' : ''}`}
              >
                {message}
              </span>
              <span className="block">保存地址后和 ply 启动时会自动检查更新。</span>
            </Field.Description>
          </Field.Root>
        </div>
        <div className="ml-auto shrink-0">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={cannotCheck}
            onClick={() => void check()}
          >
            检查更新
          </Button>
        </div>
      </div>
    </div>
  );
}
