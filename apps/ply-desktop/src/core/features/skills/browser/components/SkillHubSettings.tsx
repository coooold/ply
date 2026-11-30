import { DEFAULT_SKILL_HUB_URL } from '@ply/builtin-skills';
import { Button, Input } from '@ply/ui/react/primitives';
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
  const cannotSave = model.isLoading || pending !== undefined || !dirty;
  const cannotCheck = model.isLoading || pending !== undefined || checking || dirty;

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
    <form onSubmit={(event) => void save(event)} className="flex flex-col gap-2 pt-3 pb-4">
      <label htmlFor={inputId} className="text-sm font-medium text-foreground">
        SkillHub Git 地址
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          id={inputId}
          bare
          className="grow basis-56 bg-background-secondary focus-visible:outline-2 focus-visible:outline-border-primary"
          value={draft}
          placeholder={DEFAULT_SKILL_HUB_URL}
          aria-describedby={helpId}
          aria-invalid={saveError ? true : undefined}
          aria-errormessage={saveError ? statusId : undefined}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          disabled={model.isLoading || pending === 'save'}
          onChange={(event) => {
            setEdit({ url, draft: event.target.value });
            setError(undefined);
          }}
        />
        <div className="flex shrink-0 items-center gap-2">
          <Button type="submit" variant="primary" disabled={cannotSave}>
            保存
          </Button>
          <Button type="button" variant="ghost" disabled={cannotCheck} onClick={() => void check()}>
            检查更新
          </Button>
        </div>
      </div>
      <p id={helpId} className="text-xs text-foreground-muted">
        支持 SSH 和 HTTPS，留空保存可恢复默认地址。保存后和 ply
        启动时会自动检查更新。只使用可信仓库，技能内容会提供给 Agent。
      </p>
      <p
        id={statusId}
        role="status"
        className={`text-xs wrap-anywhere ${isError ? 'text-destructive' : 'text-foreground-muted'}`}
      >
        {message}
      </p>
    </form>
  );
}
