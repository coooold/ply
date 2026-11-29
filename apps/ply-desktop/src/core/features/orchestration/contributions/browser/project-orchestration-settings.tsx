import { isSupportedAgentProviderId } from '@ply/plugins/agents/types';
import { Button, Input, Textarea } from '@ply/ui/react/primitives';
import { useEffect, useState } from 'react';
import { getOrchestrationClient } from '../../api/client';
import {
  requirementBranchPrefix,
  validateState,
  type AgentRole,
  type ProjectRequirementsState,
  type WorkflowTemplate,
} from '../../api/model';
import type { AgentExecution } from '../../api/model';
import { ExecutionProfileEditor, executionLabel } from '../../browser/execution-profile-editor';

type Edit =
  | { kind: 'project'; value: AgentExecution; original: AgentExecution }
  | { kind: 'role'; original?: AgentRole; value: AgentRole }
  | { kind: 'template'; original?: WorkflowTemplate; source: string };

const formatJson = (value: unknown) => JSON.stringify(value, null, 2);
const message = (err: unknown) => (err instanceof Error ? err.message : '无法访问项目编排配置');

export function ProjectOrchestrationSettings({
  projectId,
  onEditStateChange,
}: {
  projectId: string;
  onEditStateChange?: (state: 'clean' | 'dirty' | 'saving') => void;
}) {
  const [config, setConfig] = useState<ProjectRequirementsState | null>(null);
  const [edit, setEdit] = useState<Edit | null>(null);
  const [section, setSection] = useState<'templates' | 'roles'>('templates');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [refresh, setRefresh] = useState(0);

  const editState = saving ? 'saving' : edit ? 'dirty' : 'clean';
  useEffect(() => {
    onEditStateChange?.(editState);
    return () => onEditStateChange?.('clean');
  }, [editState, onEditStateChange]);

  useEffect(() => {
    let current = true;
    setLoading(true);
    setError('');
    void getOrchestrationClient()
      .then((client) => client.load({ projectId }))
      .then(
        (state) => {
          if (current) {
            setConfig(state);
            setLoading(false);
          }
        },
        (err: unknown) => {
          if (current) {
            setError(message(err));
            setLoading(false);
          }
        }
      );
    return () => {
      current = false;
    };
  }, [projectId, refresh]);

  function select(next: Edit | null) {
    setEdit(next);
    setError('');
  }

  const editedProvider =
    edit?.kind === 'project'
      ? edit.value.provider
      : edit?.kind === 'role'
        ? edit.value.execution?.provider
        : undefined;
  const needsAgentSelection =
    editedProvider !== undefined && !isSupportedAgentProviderId(editedProvider);

  async function save() {
    if (!edit || !config || saving || needsAgentSelection) return;
    setSaving(true);
    setError('');
    try {
      const client = await getOrchestrationClient();
      const latest = await client.load({ projectId });
      if (edit.kind === 'project') {
        if (formatJson(latest.execution) !== formatJson(edit.original))
          throw Error('项目执行配置已更改，请重新加载。');
        setConfig(
          await client.saveSettings({
            projectId,
            roles: latest.roles,
            templates: latest.templates,
            execution: edit.value,
          })
        );
        setEdit(null);
        return;
      }
      const items = edit.kind === 'role' ? latest.roles : latest.templates;
      if (
        edit.original &&
        formatJson(items.find((item) => item.id === edit.original?.id)) !==
          formatJson(edit.original)
      ) {
        throw new Error('此配置已在其他窗口中修改。请取消编辑并重新加载。');
      }

      let roles = latest.roles;
      let templates = latest.templates;
      if (edit.kind === 'role') {
        const value = {
          ...edit.value,
          name: edit.value.name.trim(),
          prompt: edit.value.prompt.trim(),
        };
        if (!value.name || !value.prompt) throw new Error('名称和提示词不能为空。');
        roles = edit.original
          ? roles.map((r) => (r.id === value.id ? value : r))
          : [...roles, value];
      } else {
        const candidate: unknown = JSON.parse(edit.source);
        if (
          !candidate ||
          typeof candidate !== 'object' ||
          !('id' in candidate) ||
          typeof candidate.id !== 'string'
        ) {
          throw new Error('编排文件必须包含字符串 id。');
        }
        if (edit.original && candidate.id !== edit.original.id)
          throw new Error('编辑现有编排时不能更改 id。');
        // The shared validator checks the JSON shape, role references and dependency graph.
        const next = edit.original
          ? templates.map((t) => (t.id === candidate.id ? candidate : t))
          : [...templates, candidate];
        templates = validateState({ ...latest, plans: [], templates: next }).templates;
      }
      validateState({ ...latest, plans: [], roles, templates });
      setConfig(await client.saveSettings({ projectId, roles, templates }));
      setEdit(null);
    } catch (err) {
      setError(message(err));
    } finally {
      setSaving(false);
    }
  }

  function create() {
    const id = crypto.randomUUID();
    if (section === 'roles') {
      select({ kind: 'role', value: { id, name: '', prompt: '', write: false } });
    } else if (config?.roles[0]) {
      select({
        kind: 'template',
        source: formatJson({
          id,
          name: '新编排',
          description: '',
          branchPrefix: requirementBranchPrefix({ id }),
          steps: [{ id: 'start', title: '分析需求', roleId: config.roles[0].id, deps: [] }],
        }),
      });
    }
  }

  return (
    <section
      aria-label="项目任务编排"
      className="flex flex-col gap-3 rounded-lg border border-border p-4"
    >
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">任务编排</h3>
        <code className="text-xs text-foreground-muted">.ply/orchestration.json</code>
      </div>
      {config && (
        <div className="flex items-center justify-between gap-3 rounded-md border border-border p-3">
          <div>
            <p className="text-sm font-medium">项目默认执行配置</p>
            <p className="text-xs text-foreground-muted">{executionLabel(config.execution)}</p>
          </div>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={!!edit}
            onClick={() =>
              select({ kind: 'project', value: config.execution, original: config.execution })
            }
          >
            编辑项目默认值
          </Button>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          type="button"
          variant={section === 'templates' ? 'secondary' : 'ghost'}
          disabled={!!edit}
          onClick={() => setSection('templates')}
        >
          预制编排
        </Button>
        <Button
          size="sm"
          type="button"
          variant={section === 'roles' ? 'secondary' : 'ghost'}
          disabled={!!edit}
          onClick={() => setSection('roles')}
        >
          Agent 类型
        </Button>
        {!edit && config && (
          <Button className="ml-auto" type="button" size="sm" variant="secondary" onClick={create}>
            {section === 'templates' ? '新增编排' : '新增类型'}
          </Button>
        )}
      </div>
      {loading && (
        <p role="status" className="text-xs text-foreground-muted">
          正在读取项目配置…
        </p>
      )}
      {error && (
        <div role="alert" className="text-sm text-foreground">
          <p>{error}</p>
          {!edit && (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => setRefresh((v) => v + 1)}
            >
              重新加载
            </Button>
          )}
        </div>
      )}
      {!loading && !edit && config && (
        <div className="divide-y divide-border">
          {section === 'templates'
            ? config.templates.map((item) => (
                <div key={item.id} className="flex items-center gap-3 py-2">
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-medium">{item.name}</div>
                    <p className="truncate text-xs text-foreground-muted">
                      {item.steps.map((step) => step.title).join(' · ')}
                    </p>
                    <p className="text-xs break-words text-foreground-muted">
                      新分支格式：
                      <code>{`YYMMDD-${requirementBranchPrefix(item)}-<slug>`}</code>
                    </p>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() =>
                      select({ kind: 'template', original: item, source: formatJson(item) })
                    }
                  >
                    编辑编排文件
                  </Button>
                </div>
              ))
            : config.roles.map((item) => (
                <div key={item.id} className="flex items-center gap-3 py-2">
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-medium">{item.name}</div>
                    <p className="truncate text-xs text-foreground-muted">{item.prompt}</p>
                    <p className="text-xs text-foreground-muted">
                      {item.execution
                        ? executionLabel(item.execution)
                        : '继承项目 · ' + executionLabel(config.execution)}
                    </p>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() => select({ kind: 'role', original: item, value: { ...item } })}
                  >
                    编辑类型
                  </Button>
                </div>
              ))}
        </div>
      )}
      {edit && (
        <fieldset disabled={saving} className="flex flex-col gap-3">
          {edit.kind === 'project' ? (
            <ExecutionProfileEditor
              value={edit.value}
              onChange={(value) => setEdit({ ...edit, value })}
            />
          ) : edit.kind === 'template' ? (
            <>
              <label className="text-sm font-medium">
                编排 JSON
                <Textarea
                  aria-label="编排 JSON"
                  spellCheck={false}
                  className="mt-1 min-h-72 font-mono text-xs"
                  value={edit.source}
                  onChange={(e) => setEdit({ ...edit, source: e.target.value })}
                />
              </label>
              <p className="text-xs text-foreground-muted">
                <code>branchPrefix</code> 可选，用于指定新分支类别。以小写字母开头，最多 20
                字符，可用小写字母、数字和连字符分隔。系统生成日期和分支词干，仅在重名时追加四位随机数字。
              </p>
            </>
          ) : (
            <>
              <label className="text-sm font-medium">
                类型名称
                <Input
                  value={edit.value.name}
                  onChange={(e) =>
                    setEdit({ ...edit, value: { ...edit.value, name: e.target.value } })
                  }
                />
              </label>
              <label className="text-sm font-medium">
                项目提示词
                <Textarea
                  rows={5}
                  value={edit.value.prompt}
                  onChange={(e) =>
                    setEdit({ ...edit, value: { ...edit.value, prompt: e.target.value } })
                  }
                />
              </label>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={edit.value.write}
                  onChange={(e) =>
                    setEdit({ ...edit, value: { ...edit.value, write: e.target.checked } })
                  }
                />
                需要工作树写入权
              </label>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={!edit.value.execution}
                  onChange={(e) =>
                    setEdit({
                      ...edit,
                      value: {
                        ...edit.value,
                        execution: e.target.checked ? undefined : config?.execution,
                      },
                    })
                  }
                />
                继承项目执行配置
              </label>
              {edit.value.execution && (
                <ExecutionProfileEditor
                  value={edit.value.execution}
                  onChange={(execution) =>
                    setEdit({ ...edit, value: { ...edit.value, execution } })
                  }
                />
              )}
              <code className="text-xs text-foreground-muted">{edit.value.id}</code>
            </>
          )}
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => {
                select(null);
                setRefresh((v) => v + 1);
              }}
            >
              取消
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={needsAgentSelection}
              onClick={() => void save()}
            >
              {saving ? '正在保存…' : '保存项目配置'}
            </Button>
          </div>
        </fieldset>
      )}
    </section>
  );
}
