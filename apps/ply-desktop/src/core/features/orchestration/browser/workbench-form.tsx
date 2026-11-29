import { Button, Checkbox, Input, Select } from '@ply/ui/react/primitives';
import { useState, type ReactNode } from 'react';
import type { Json, SchemaRef } from '../api/plugins/protocol';
import { jsonSchema } from '../api/plugins/protocol';
import {
  candidateReviewFormSchema,
  developmentPlanSchema,
  requirementDocumentSchema,
  technicalDocumentSchema,
  testPlanSchema,
  type TestScenario,
} from '../api/plugins/schemas';
import {
  useWorkbenchMarkdownDraft,
  workbenchMarkdownBody,
  WorkbenchMarkdownEditor,
} from './workbench-markdown';
import {
  WorkbenchField,
  WorkbenchPlanEditor,
  WorkbenchTextarea,
  type PlanRepository,
} from './workbench-plan-editor';

type Props = {
  schema: SchemaRef;
  busy: boolean;
  title: string;
  projects: readonly PlanRepository[];
  scenarios: readonly TestScenario[];
  draft?: Json;
  documentInstructions?: string;
  onSubmit: (value: Json) => Promise<boolean>;
};

function Form({
  title,
  busy,
  submitDisabled,
  children,
  onSubmit,
}: {
  title: string;
  busy: boolean;
  submitDisabled?: boolean;
  children: ReactNode;
  onSubmit: () => void;
}) {
  return (
    <form
      aria-label={title}
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy && !submitDisabled) onSubmit();
      }}
    >
      <fieldset disabled={busy} className="space-y-2 p-0">
        {children}
      </fieldset>
      <Button type="submit" variant="primary" size="sm" disabled={busy || submitDisabled}>
        {title}
      </Button>
    </form>
  );
}

const list = (str: string) =>
  str
    .split('\n')
    .map((item) => item.trim())
    .filter(Boolean);

function RequirementForm({ title, busy, onSubmit, draft, documentInstructions }: Props) {
  const initial = requirementDocumentSchema.safeParse(draft).data;
  const document = useWorkbenchMarkdownDraft(workbenchMarkdownBody(draft));
  const [name, setName] = useState(initial?.title ?? title);
  const [goals, setGoals] = useState(initial?.goals.join('\n') ?? '');
  const [criteria, setCriteria] = useState(initial?.successCriteria.join('\n') ?? '');
  const [scope, setScope] = useState(initial?.outOfScope.join('\n') ?? '');
  const [questions, setQuestions] = useState(initial?.questions.join('\n') ?? '');
  return (
    <Form
      title="提交需求文档"
      busy={busy}
      onSubmit={() =>
        void onSubmit({
          title: name,
          goals: list(goals),
          successCriteria: list(criteria),
          outOfScope: list(scope),
          questions: list(questions),
          ...document.payload,
        })
      }
    >
      <WorkbenchMarkdownEditor {...document} instructions={documentInstructions} />
      <WorkbenchField title="文档名称">
        <Input
          bare
          className="bg-background-secondary"
          required
          value={name}
          onChange={(event) => setName(event.currentTarget.value)}
        />
      </WorkbenchField>
      <WorkbenchField title="业务目标（每行一项）">
        <WorkbenchTextarea required value={goals} onChange={setGoals} />
      </WorkbenchField>
      <WorkbenchField title="成功条件（每行一项）">
        <WorkbenchTextarea required value={criteria} onChange={setCriteria} />
      </WorkbenchField>
      <WorkbenchField title="范围之外（每行一项）">
        <WorkbenchTextarea value={scope} onChange={setScope} />
      </WorkbenchField>
      <WorkbenchField title="待确认问题（每行一项）">
        <WorkbenchTextarea value={questions} onChange={setQuestions} />
      </WorkbenchField>
    </Form>
  );
}

function CommitForm({ busy, onSubmit }: Props) {
  const [commit, setCommit] = useState('');
  return (
    <Form title="提交验证" busy={busy} onSubmit={() => void onSubmit({ commit: commit.trim() })}>
      <p className="text-xs text-foreground-muted">
        提交任务树中的完整 Git 提交 ID。会话停止并不代表交付，工作台会核对提交并验证。
      </p>
      <WorkbenchField title="Git 提交 ID">
        <Input
          bare
          className="bg-background-secondary font-mono"
          required
          pattern="([a-f0-9]{40}|[a-f0-9]{64})"
          value={commit}
          onChange={(event) => setCommit(event.currentTarget.value)}
        />
      </WorkbenchField>
    </Form>
  );
}

const resultLabels = { pass: '通过', fail: '失败', blocked: '阻塞' } as const;

function ManualForm({ busy, onSubmit, scenarios }: Props) {
  const relevant = scenarios.filter((scenario) => scenario.method === 'manual');
  const [results, setResults] = useState<
    Record<string, { status?: keyof typeof resultLabels; detail: string }>
  >({});
  return (
    <Form
      title="提交实测结果"
      busy={busy}
      submitDisabled={relevant.some(
        ({ id }) => !results[id]?.status || !results[id]?.detail.trim()
      )}
      onSubmit={() =>
        void onSubmit({
          results: relevant.flatMap(({ id }) => {
            const result = results[id];
            return result?.status
              ? [{ scenarioId: id, status: result.status, detail: result.detail.trim() }]
              : [];
          }),
        })
      }
    >
      {!relevant.length && (
        <p className="text-sm text-foreground-muted">此版测试方案未列出人工场景。</p>
      )}
      {relevant.map((scenario) => {
        const result = results[scenario.id];
        return (
          <fieldset key={scenario.id} className="space-y-2 p-0">
            <legend className="text-sm font-medium">
              {scenario.title}（{scenario.id}）
            </legend>
            <ol className="list-decimal space-y-1 pl-6 text-sm">
              {scenario.steps.map((step, index) => (
                <li key={index}>{step}</li>
              ))}
            </ol>
            <p className="text-sm">预期：{scenario.expected}</p>
            <Select.Root
              value={result?.status ?? null}
              onValueChange={(status) => {
                if (status === 'pass' || status === 'fail' || status === 'blocked') {
                  setResults((current) => ({
                    ...current,
                    [scenario.id]: { status, detail: current[scenario.id]?.detail ?? '' },
                  }));
                }
              }}
            >
              <Select.Trigger
                aria-label={scenario.title + '结果'}
                className="border-transparent bg-background-secondary"
              >
                {result?.status ? resultLabels[result.status] : '选择结果'}
              </Select.Trigger>
              <Select.Content>
                <Select.Item value="pass">通过</Select.Item>
                <Select.Item value="fail">失败</Select.Item>
                <Select.Item value="blocked">阻塞</Select.Item>
              </Select.Content>
            </Select.Root>
            <WorkbenchField title={scenario.title + '实测记录'}>
              <WorkbenchTextarea
                required
                value={result?.detail ?? ''}
                onChange={(detail) =>
                  setResults((current) => ({
                    ...current,
                    [scenario.id]: { ...current[scenario.id], detail },
                  }))
                }
              />
            </WorkbenchField>
          </fieldset>
        );
      })}
    </Form>
  );
}

function DraftInput({
  title,
  value,
  onChange,
  required = false,
}: {
  title: string;
  value: string;
  onChange: (value: string) => void;
  required?: boolean;
}) {
  return (
    <WorkbenchField title={title}>
      <Input
        bare
        className="bg-background-secondary"
        required={required}
        value={value}
        onChange={(event) => onChange(event.currentTarget.value)}
      />
    </WorkbenchField>
  );
}

function DraftSelect<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly (readonly [T, string])[];
  onChange: (value: T) => void;
}) {
  return (
    <Select.Root
      value={value}
      onValueChange={(next) => {
        if (next) onChange(next);
      }}
    >
      <Select.Trigger aria-label={label} className="border-transparent bg-background-secondary">
        {options.find(([id]) => id === value)?.[1] ?? label}
      </Select.Trigger>
      <Select.Content>
        {options.map(([id, title]) => (
          <Select.Item key={id} value={id}>
            {title}
          </Select.Item>
        ))}
      </Select.Content>
    </Select.Root>
  );
}

function updateItem<T>(items: T[], index: number, patch: Partial<T>): T[] {
  return items.map((item, i) => (i === index ? { ...item, ...patch } : item));
}

function TechnicalForm({ projects, busy, onSubmit, draft, documentInstructions }: Props) {
  const initial = technicalDocumentSchema.safeParse(draft).data;
  const document = useWorkbenchMarkdownDraft(workbenchMarkdownBody(draft));
  const options = projects.map(({ id, name }) => [id, name] as const);
  const newModule = () => ({ repositoryId: projects[0]?.id ?? '', path: '.', description: '' });
  const [summary, setSummary] = useState(initial?.summary ?? '');
  const [questions, setQuestions] = useState(initial?.questions.join('\n') ?? '');
  const [modules, setModules] = useState(() => initial?.modules ?? [newModule()]);
  const [interfaces, setInterfaces] = useState(initial?.interfaces ?? []);
  return (
    <Form
      title="提交技术方案"
      busy={busy}
      onSubmit={() =>
        void onSubmit({
          summary,
          modules,
          interfaces,
          questions: list(questions),
          ...document.payload,
        })
      }
    >
      <WorkbenchMarkdownEditor {...document} instructions={documentInstructions} />
      <WorkbenchField title="方案概要">
        <WorkbenchTextarea required value={summary} onChange={setSummary} />
      </WorkbenchField>
      {modules.map((item, index) => (
        <fieldset key={index} className="space-y-2 p-0">
          <legend className="text-sm font-medium">服务模块 {index + 1}</legend>
          <DraftSelect
            label="模块所属仓库"
            options={options}
            value={item.repositoryId}
            onChange={(repositoryId) => setModules(updateItem(modules, index, { repositoryId }))}
          />
          <DraftInput
            title="模块相对目录（. 表示仓库根）"
            value={item.path}
            required
            onChange={(path) => setModules(updateItem(modules, index, { path }))}
          />
          <WorkbenchField title="模块职责">
            <WorkbenchTextarea
              required
              value={item.description}
              onChange={(description) => setModules(updateItem(modules, index, { description }))}
            />
          </WorkbenchField>
          {modules.length > 1 && (
            <Button
              type="button"
              size="xs"
              onClick={() => setModules(modules.filter((_, i) => i !== index))}
            >
              移除此模块
            </Button>
          )}
        </fieldset>
      ))}
      <Button type="button" size="xs" onClick={() => setModules([...modules, newModule()])}>
        添加服务模块
      </Button>
      {interfaces.map((item, index) => (
        <fieldset key={item.id} className="space-y-2 p-0">
          <legend className="text-sm font-medium">接口约定 {index + 1}</legend>
          <DraftInput
            title="接口名称"
            value={item.title}
            required
            onChange={(title) => setInterfaces(updateItem(interfaces, index, { title }))}
          />
          <WorkbenchField title="边界、输入输出和兼容约定">
            <WorkbenchTextarea
              required
              value={item.contract}
              onChange={(contract) => setInterfaces(updateItem(interfaces, index, { contract }))}
            />
          </WorkbenchField>
          <Button
            type="button"
            size="xs"
            onClick={() => setInterfaces(interfaces.filter((_, i) => i !== index))}
          >
            移除此约定
          </Button>
        </fieldset>
      ))}
      <Button
        type="button"
        size="xs"
        onClick={() =>
          setInterfaces([...interfaces, { id: crypto.randomUUID(), title: '', contract: '' }])
        }
      >
        添加接口约定
      </Button>
      <WorkbenchField title="待确认问题（每行一项）">
        <WorkbenchTextarea value={questions} onChange={setQuestions} />
      </WorkbenchField>
    </Form>
  );
}

type ScenarioDraft = Omit<TestScenario, 'steps' | 'taskIds'> & { steps: string; taskIds: string };

function ScenarioForm({ projects, busy, onSubmit, draft, documentInstructions }: Props) {
  const initial = testPlanSchema.safeParse(draft).data;
  const document = useWorkbenchMarkdownDraft(workbenchMarkdownBody(draft));
  const makeScenario = (): ScenarioDraft => ({
    id: '',
    title: '',
    scope: 'repository',
    method: 'manual',
    repositoryIds: projects[0] ? [projects[0].id] : [],
    steps: '',
    expected: '',
    taskIds: '',
  });
  const [scenarios, setScenarios] = useState<ScenarioDraft[]>(
    () =>
      initial?.scenarios.map((scenario) => ({
        ...scenario,
        steps: scenario.steps.join('\n'),
        taskIds: scenario.taskIds.join('\n'),
      })) ?? [makeScenario()]
  );
  const validScopes = scenarios.every(({ scope, repositoryIds }) =>
    scope === 'repository' ? repositoryIds.length === 1 : repositoryIds.length > 1
  );
  return (
    <Form
      title="提交测试方案"
      busy={busy}
      submitDisabled={!validScopes}
      onSubmit={() =>
        void onSubmit({
          scenarios: scenarios.map((scenario) => ({
            ...scenario,
            steps: list(scenario.steps),
            taskIds: list(scenario.taskIds),
          })),
          ...document.payload,
        })
      }
    >
      <WorkbenchMarkdownEditor {...document} instructions={documentInstructions} />
      <p className="text-xs text-foreground-muted">
        自动场景 ID 必须对应基线提交中 .ply/verification.json 的同名条目。步骤只作为说明，不会当作
        shell 命令执行。
      </p>
      {scenarios.map((item, index) => {
        const set = (patch: Partial<ScenarioDraft>) =>
          setScenarios(updateItem(scenarios, index, patch));
        return (
          <fieldset key={index} className="space-y-2 p-0">
            <legend className="text-sm font-medium">验证场景 {index + 1}</legend>
            <div className="grid gap-2 sm:grid-cols-2">
              <DraftInput title="场景 ID" value={item.id} required onChange={(id) => set({ id })} />
              <DraftInput
                title="场景名称"
                value={item.title}
                required
                onChange={(title) => set({ title })}
              />
            </div>
            <div className="flex flex-wrap gap-2">
              <DraftSelect
                label="验证范围"
                value={item.scope}
                options={[
                  ['repository', '单仓'],
                  ['bundle', '跨仓组合'],
                ]}
                onChange={(scope) =>
                  set({
                    scope,
                    repositoryIds: item.repositoryIds.slice(
                      0,
                      scope === 'repository' ? 1 : undefined
                    ),
                  })
                }
              />
              <DraftSelect
                label="执行方式"
                value={item.method}
                options={[
                  ['manual', '人工验证'],
                  ['automatic', '自动验证'],
                ]}
                onChange={(method) => set({ method })}
              />
            </div>
            {item.scope === 'repository' ? (
              <DraftSelect
                label="验证仓库"
                value={item.repositoryIds[0] ?? ''}
                options={projects.map(({ id, name }) => [id, name])}
                onChange={(repositoryId) => set({ repositoryIds: [repositoryId] })}
              />
            ) : (
              <fieldset className="flex flex-wrap gap-2 p-0">
                <legend className="text-sm text-foreground-muted">参与联调仓库（至少两个）</legend>
                {projects.map(({ id, name }) => (
                  <label key={id} className="flex items-center gap-2 text-sm">
                    <Checkbox
                      aria-label={name}
                      checked={item.repositoryIds.includes(id)}
                      onCheckedChange={(checked) =>
                        set({
                          repositoryIds: checked
                            ? [...item.repositoryIds, id]
                            : item.repositoryIds.filter((candidate) => candidate !== id),
                        })
                      }
                    />
                    {name}
                  </label>
                ))}
              </fieldset>
            )}
            <WorkbenchField title="执行步骤（每行一项）">
              <WorkbenchTextarea required value={item.steps} onChange={(steps) => set({ steps })} />
            </WorkbenchField>
            <WorkbenchField title="预期结果">
              <WorkbenchTextarea
                required
                value={item.expected}
                onChange={(expected) => set({ expected })}
              />
            </WorkbenchField>
            <WorkbenchField title="关联任务 ID（可选，每行一项）">
              <WorkbenchTextarea value={item.taskIds} onChange={(taskIds) => set({ taskIds })} />
            </WorkbenchField>
            {scenarios.length > 1 && (
              <Button
                type="button"
                size="xs"
                onClick={() => setScenarios(scenarios.filter((_, i) => i !== index))}
              >
                移除此场景
              </Button>
            )}
          </fieldset>
        );
      })}
      <Button type="button" size="xs" onClick={() => setScenarios([...scenarios, makeScenario()])}>
        添加测试场景
      </Button>
    </Form>
  );
}

function ReviewForm({ busy, onSubmit, draft }: Props) {
  const initial = candidateReviewFormSchema.safeParse(draft).data;
  const [summary, setSummary] = useState(initial?.summary ?? '');
  const [findings, setFindings] = useState(() =>
    (initial?.findings ?? []).map((item) => ({ ...item, taskIds: item.taskIds.join('\n') }))
  );
  return (
    <Form
      title="提交候选审查"
      busy={busy}
      onSubmit={() =>
        void onSubmit({
          summary,
          findings: findings.map((item) => ({ ...item, taskIds: list(item.taskIds) })),
        })
      }
    >
      <WorkbenchField title="审查结论">
        <WorkbenchTextarea required value={summary} onChange={setSummary} />
      </WorkbenchField>
      {findings.map((item, index) => (
        <fieldset key={index} className="space-y-2 p-0">
          <legend className="text-sm font-medium">审查发现 {index + 1}</legend>
          <DraftSelect
            label="问题级别"
            value={item.severity}
            options={[
              ['blocker', '阻塞项'],
              ['note', '建议'],
            ]}
            onChange={(severity) => setFindings(updateItem(findings, index, { severity }))}
          />
          <WorkbenchField title="问题说明">
            <WorkbenchTextarea
              required
              value={item.message}
              onChange={(message) => setFindings(updateItem(findings, index, { message }))}
            />
          </WorkbenchField>
          <WorkbenchField title="涉及任务 ID（每行一项）">
            <WorkbenchTextarea
              value={item.taskIds}
              onChange={(taskIds) => setFindings(updateItem(findings, index, { taskIds }))}
            />
          </WorkbenchField>
          <Button
            type="button"
            size="xs"
            onClick={() => setFindings(findings.filter((_, i) => i !== index))}
          >
            移除此项
          </Button>
        </fieldset>
      ))}
      <Button
        type="button"
        size="xs"
        onClick={() =>
          setFindings([...findings, { severity: 'blocker', message: '', taskIds: '' }])
        }
      >
        添加审查发现
      </Button>
    </Form>
  );
}

function JsonEvidenceForm({ schema, busy, onSubmit, draft }: Props) {
  const [value, setValue] = useState(() => JSON.stringify(draft ?? {}, null, 2));
  const [error, setError] = useState('');
  return (
    <Form
      title="提交表单"
      busy={busy}
      onSubmit={() => {
        try {
          const payload = jsonSchema.parse(JSON.parse(value));
          setError('');
          void onSubmit(payload);
        } catch (error) {
          setError(
            error instanceof SyntaxError
              ? '不是有效的 JSON，请检查逗号、引号和括号。'
              : error instanceof Error
                ? error.message
                : String(error)
          );
        }
      }}
    >
      <WorkbenchField title={schema.kind + ' · JSON 结构（版本 ' + schema.schemaVersion + '）'}>
        <WorkbenchTextarea required value={value} onChange={setValue} />
      </WorkbenchField>
      {error && (
        <p role="alert" className="text-sm whitespace-pre-wrap">
          {error}
        </p>
      )}
    </Form>
  );
}

export function WorkbenchForm(props: Props) {
  // Unknown plugin forms are still sent through validated host state; don't reinterpret a newer schema.
  if (props.schema.schemaVersion !== 1) return <JsonEvidenceForm {...props} />;
  switch (props.schema.kind) {
    case 'development.plan': {
      const initial = developmentPlanSchema
        .safeParse(props.draft)
        .data?.milestones.map((entry) => ({
          ...entry,
          acceptance: entry.acceptance.join('\n'),
          tasks: entry.tasks.map((task) => ({
            ...task,
            modulePaths: task.modulePaths.join('\n'),
            baselineCommit: task.baselineCommit ?? '',
            dependencies: task.dependencies ?? [],
            consumes: task.consumes ?? [],
            consumesInterfaces: task.consumesInterfaces ?? false,
          })),
        }));
      return (
        <WorkbenchPlanEditor
          projects={props.projects}
          initial={initial}
          initialMarkdown={workbenchMarkdownBody(props.draft)}
          documentInstructions={props.documentInstructions}
          busy={props.busy}
          onSubmit={props.onSubmit}
        />
      );
    }
    case 'requirement.doc':
      return <RequirementForm {...props} />;
    case 'technical.doc':
      return <TechnicalForm {...props} />;
    case 'test.plan':
      return <ScenarioForm {...props} />;
    case 'candidate.review.form':
      return <ReviewForm {...props} />;
    case 'form.repo-task':
      return <CommitForm {...props} />;
    case 'manual.acceptance.form':
      return <ManualForm {...props} />;
    default:
      return <JsonEvidenceForm {...props} />;
  }
}
