import { Button, Input, Textarea } from '@ply/ui/react/primitives';
import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { z } from 'zod';
import { getOrchestrationClient, type OrchestrationClient } from '../../api/client';
import { isSimpleWorkbenchTemplate } from '../../api/workbench-contract';
import { useWorkbenchTemplates, workbenchTemplatesKey } from './use-workbench-requirements';

type Template = Awaited<ReturnType<OrchestrationClient['workbenchTemplates']>>[number];
type Edit = {
  simple: boolean;
  id: string;
  title: string;
  expectedVersion: number;
  definition: string;
};

const inputClass = 'w-full rounded-lg border-transparent bg-background-secondary px-3 py-2 text-sm';
const templateDefinition = z.record(z.string(), z.json());
const metadataKeys = new Set(['id', 'version', 'title']);

export function GlobalWorkflowTemplateSettings() {
  const query = useWorkbenchTemplates();
  const cache = useQueryClient();
  const pending = useRef(false);
  const [edit, setEdit] = useState<Edit | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  function begin(template: Template, copy: boolean) {
    setError('');
    setNotice('');
    setEdit({
      simple: isSimpleWorkbenchTemplate(template.definition),
      id: copy ? crypto.randomUUID() : template.id,
      title: copy ? `${template.title}（副本）` : template.title,
      expectedVersion: copy ? 0 : template.version,
      definition: JSON.stringify(
        Object.fromEntries(
          Object.entries(templateDefinition.parse(template.definition)).filter(
            ([key]) => !metadataKeys.has(key)
          )
        ),
        null,
        2
      ),
    });
  }

  async function publish() {
    if (!edit?.title.trim() || pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      let value: unknown;
      try {
        value = JSON.parse(edit.definition);
      } catch {
        throw new Error('工作流模板的 JSON 格式有误。');
      }
      const body = templateDefinition.parse(value);
      const title = edit.title.trim();
      const saved = await (
        await getOrchestrationClient()
      ).workbenchPublishTemplate({
        id: edit.id,
        title,
        definition: { ...body, id: edit.id, title, version: edit.expectedVersion + 1 },
        expectedVersion: edit.expectedVersion,
      });
      setEdit(null);
      setNotice(`已发布 ${saved.title} · v${saved.version}。已有需求仍使用各自锁定的版本。`);
      void cache.invalidateQueries({ queryKey: workbenchTemplatesKey });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '无法发布模板。');
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <p className="text-sm text-foreground-muted">
        这里的模板可用于所有项目。发布新版本只影响之后创建的流程，不会修改已有工作流。
      </p>
      {query.isPending && (
        <p role="status" className="text-sm">
          正在读取模板…
        </p>
      )}
      {query.error && (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
          <span>无法读取模板：{query.error.message}</span>
          <Button type="button" size="sm" variant="ghost" onClick={() => void query.refetch()}>
            重试
          </Button>
        </div>
      )}
      {query.data?.map((template) => (
        <div className="flex flex-wrap items-center gap-2" key={template.id}>
          <p className="min-w-0 flex-1 text-sm font-medium">
            {template.title} <span className="text-foreground-muted">· v{template.version}</span>
          </p>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={!!edit}
            aria-label={`编辑 ${template.title}`}
            onClick={() => begin(template, false)}
          >
            编辑
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={!!edit}
            aria-label={`复制 ${template.title}`}
            onClick={() => begin(template, true)}
          >
            复制为新模板
          </Button>
        </div>
      ))}
      {edit && (
        <fieldset disabled={busy} className="grid min-w-0 gap-2">
          <legend className="mb-2 text-sm font-medium">
            {edit.expectedVersion ? `编辑 v${edit.expectedVersion}` : '新模板'}
          </legend>
          <label className="grid gap-1 text-sm">
            模板名称
            <Input
              bare
              className={inputClass}
              value={edit.title}
              maxLength={255}
              onChange={(event) => setEdit({ ...edit, title: event.target.value })}
            />
          </label>
          <label className="grid min-w-0 gap-1 text-sm">
            工作流模板 JSON
            {edit.simple && (
              <span className="text-foreground-muted">
                简化流程固定为开发、测试和归档。仓库、开发目标与交付策略在创建时填写。
              </span>
            )}
            <Textarea
              spellCheck={false}
              className={`${inputClass} min-h-48 font-mono text-xs`}
              value={edit.definition}
              onChange={(event) => setEdit({ ...edit, definition: event.target.value })}
            />
          </label>
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => {
                setEdit(null);
                setError('');
                void query.refetch();
              }}
            >
              取消
            </Button>
            <Button
              type="button"
              size="sm"
              variant="primary"
              className="border-transparent"
              disabled={!edit.title.trim() || busy}
              onClick={() => void publish()}
            >
              {busy ? '正在发布…' : '发布模板版本'}
            </Button>
          </div>
        </fieldset>
      )}
      {error && (
        <p role="alert" className="text-sm">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="text-sm">
          {notice}
        </p>
      )}
    </div>
  );
}
