import { Button, Checkbox, Input, Select, Textarea } from '@ply/ui/react/primitives';
import { useState, type ReactNode } from 'react';
import type { Json } from '../api/plugins/protocol';
import { useWorkbenchMarkdownDraft, WorkbenchMarkdownEditor } from './workbench-markdown';

type Dependency = { taskId: string; gate: 'checked' | 'accepted' };
type TaskDraft = {
  id: string;
  repositoryId: string;
  goal: string;
  modulePaths: string;
  baselineCommit: string;
  dependencies: Dependency[];
  consumes: string[];
  consumesInterfaces: boolean;
};
type MilestoneDraft = {
  id: string;
  title: string;
  goal: string;
  acceptance: string;
  tasks: TaskDraft[];
};
export type PlanRepository = { id: string; name: string };

const lines = (value: string) =>
  value
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
const makeTask = (repositoryId: string): TaskDraft => ({
  id: 'task-' + crypto.randomUUID().slice(0, 8),
  repositoryId,
  goal: '',
  modulePaths: '',
  baselineCommit: '',
  dependencies: [],
  consumes: [],
  consumesInterfaces: false,
});
const makeMilestone = (repositoryId: string): MilestoneDraft => ({
  id: 'milestone-' + crypto.randomUUID().slice(0, 8),
  title: '',
  goal: '',
  acceptance: '',
  tasks: [makeTask(repositoryId)],
});

function replace<T extends { id: string }>(items: T[], id: string, change: Partial<T>): T[] {
  return items.map((item) => (item.id === id ? { ...item, ...change } : item));
}

export function WorkbenchField({ title, children }: { title: string; children: ReactNode }) {
  return (
    <label className="flex min-w-0 flex-col gap-1 text-sm">
      <span className="text-foreground-muted">{title}</span>
      {children}
    </label>
  );
}

export function WorkbenchTextarea({
  value,
  onChange,
  placeholder,
  maxLength,
  required,
  readOnly,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  maxLength?: number;
  required?: boolean;
  readOnly?: boolean;
}) {
  return (
    <Textarea
      required={required}
      readOnly={readOnly}
      maxLength={maxLength}
      rows={2}
      className="w-full border-transparent bg-background-secondary"
      value={value}
      onChange={(event) => onChange(event.currentTarget.value)}
      placeholder={placeholder}
    />
  );
}

function TaskEditor({
  task,
  projects,
  otherTasks,
  onChange,
  onRemove,
}: {
  task: TaskDraft;
  projects: readonly PlanRepository[];
  otherTasks: readonly TaskDraft[];
  onChange: (change: Partial<TaskDraft>) => void;
  onRemove?: () => void;
}) {
  return (
    <fieldset className="min-w-0 space-y-2 p-0">
      <legend className="text-sm font-medium">
        单仓任务 <code>{task.id}</code>
      </legend>
      <WorkbenchField title="任务目标">
        <Input
          bare
          className="bg-background-secondary"
          required
          value={task.goal}
          onChange={(event) => onChange({ goal: event.currentTarget.value })}
        />
      </WorkbenchField>
      <div className="grid gap-2 sm:grid-cols-2">
        <div className="flex flex-col gap-1 text-sm">
          <span className="text-foreground-muted">执行仓库</span>
          <Select.Root
            value={task.repositoryId}
            onValueChange={(repositoryId) =>
              repositoryId && onChange({ repositoryId, baselineCommit: '' })
            }
          >
            <Select.Trigger
              aria-label="执行仓库"
              className="border-transparent bg-background-secondary"
            >
              {projects.find((project) => project.id === task.repositoryId)?.name ?? '选择仓库'}
            </Select.Trigger>
            <Select.Content>
              {projects.map((project) => (
                <Select.Item key={project.id} value={project.id}>
                  {project.name}
                </Select.Item>
              ))}
            </Select.Content>
          </Select.Root>
        </div>
        <WorkbenchField title="基线提交（留空沿用当前里程碑基线）">
          <Input
            bare
            className="bg-background-secondary"
            value={task.baselineCommit}
            onChange={(event) => onChange({ baselineCommit: event.currentTarget.value })}
          />
        </WorkbenchField>
      </div>
      <WorkbenchField title="模块目录（每行一个相对路径，留空表示整个仓库）">
        <WorkbenchTextarea
          value={task.modulePaths}
          onChange={(modulePaths) => onChange({ modulePaths })}
        />
      </WorkbenchField>
      <label className="flex items-center gap-2 text-sm">
        <Checkbox
          aria-label="采用技术方案中的接口约定"
          checked={task.consumesInterfaces}
          onCheckedChange={(checked) => onChange({ consumesInterfaces: checked })}
        />
        采用技术方案中的接口约定
      </label>
      {otherTasks.length > 0 && (
        <fieldset className="space-y-1 p-0">
          <legend className="text-sm text-foreground-muted">任务依赖</legend>
          {otherTasks.map((other) => {
            const dependency = task.dependencies.find(({ taskId }) => taskId === other.id);
            return (
              <div className="flex flex-wrap items-center gap-3" key={other.id}>
                <Select.Root
                  value={dependency?.gate ?? 'none'}
                  onValueChange={(gate) => {
                    const remaining = task.dependencies.filter(({ taskId }) => taskId !== other.id);
                    onChange(
                      gate === 'accepted' || gate === 'checked'
                        ? { dependencies: [...remaining, { taskId: other.id, gate }] }
                        : {
                            dependencies: remaining,
                            consumes: task.consumes.filter((id) => id !== other.id),
                          }
                    );
                  }}
                >
                  <Select.Trigger
                    className="border-transparent bg-background-secondary"
                    aria-label={'依赖 ' + (other.goal || other.id)}
                  >
                    {other.goal || other.id}：
                    {dependency?.gate === 'accepted'
                      ? '等签收'
                      : dependency?.gate === 'checked'
                        ? '等验证通过'
                        : '无依赖'}
                  </Select.Trigger>
                  <Select.Content>
                    <Select.Item value="none">无依赖</Select.Item>
                    <Select.Item value="checked">等验证通过</Select.Item>
                    <Select.Item value="accepted">等签收</Select.Item>
                  </Select.Content>
                </Select.Root>
                {dependency && (
                  <label className="flex items-center gap-2 text-sm">
                    <Checkbox
                      aria-label={'采用 ' + (other.goal || other.id) + ' 的交付版本'}
                      checked={task.consumes.includes(other.id)}
                      onCheckedChange={(checked) =>
                        onChange({
                          consumes: checked
                            ? [...task.consumes, other.id]
                            : task.consumes.filter((id) => id !== other.id),
                        })
                      }
                    />
                    采用交付版本（否则只控制开工顺序）
                  </label>
                )}
              </div>
            );
          })}
        </fieldset>
      )}
      {onRemove && (
        <Button type="button" size="xs" onClick={onRemove}>
          移除此任务
        </Button>
      )}
    </fieldset>
  );
}

export function WorkbenchPlanEditor({
  projects,
  busy,
  initial,
  initialMarkdown,
  documentInstructions,
  onSubmit,
}: {
  projects: readonly PlanRepository[];
  busy: boolean;
  initial?: MilestoneDraft[];
  initialMarkdown?: string;
  documentInstructions?: string;
  onSubmit: (value: Json) => Promise<boolean>;
}) {
  const firstProject = projects[0]?.id ?? '';
  const [milestones, setMilestones] = useState(() => initial ?? [makeMilestone(firstProject)]);
  const document = useWorkbenchMarkdownDraft(initialMarkdown);
  function update(id: string, change: Partial<MilestoneDraft>) {
    setMilestones((current) => replace(current, id, change));
  }
  function removeReferences(current: MilestoneDraft[], ids: string[]) {
    const removed = new Set(ids);
    return current.map((milestone) => ({
      ...milestone,
      tasks: milestone.tasks
        .filter((task) => !removed.has(task.id))
        .map((task) => ({
          ...task,
          dependencies: task.dependencies.filter((dependency) => !removed.has(dependency.taskId)),
          consumes: task.consumes.filter((id) => !removed.has(id)),
        })),
    }));
  }
  return (
    <form
      aria-label="编辑开发计划"
      className="space-y-5"
      onSubmit={(event) => {
        event.preventDefault();
        if (busy) return;
        void onSubmit({
          ...document.payload,
          milestones: milestones.map((milestone) => ({
            ...milestone,
            title: milestone.title.trim(),
            goal: milestone.goal.trim(),
            acceptance: lines(milestone.acceptance),
            tasks: milestone.tasks.map(({ baselineCommit, modulePaths, ...task }) => ({
              ...task,
              goal: task.goal.trim(),
              modulePaths: lines(modulePaths),
              ...(baselineCommit.trim() ? { baselineCommit: baselineCommit.trim() } : {}),
            })),
          })),
        });
      }}
    >
      <WorkbenchMarkdownEditor {...document} instructions={documentInstructions} disabled={busy} />
      <p className="text-sm text-foreground-muted">
        里程碑按下列顺序交付。独立任务可并行；采用上游交付版本的任务会在该版变化时收到复核提示。
      </p>
      {milestones.map((milestone, index) => (
        <fieldset key={milestone.id} disabled={busy} className="min-w-0 space-y-3 p-0">
          <legend className="mb-1 text-sm font-semibold">里程碑 {index + 1}</legend>
          <WorkbenchField title="名称">
            <Input
              bare
              className="bg-background-secondary"
              required
              value={milestone.title}
              onChange={(event) => update(milestone.id, { title: event.currentTarget.value })}
            />
          </WorkbenchField>
          <WorkbenchField title="业务目标">
            <WorkbenchTextarea
              required
              value={milestone.goal}
              onChange={(goal) => update(milestone.id, { goal })}
            />
          </WorkbenchField>
          <WorkbenchField title="验收标准（每行一项）">
            <WorkbenchTextarea
              required
              value={milestone.acceptance}
              onChange={(acceptance) => update(milestone.id, { acceptance })}
            />
          </WorkbenchField>
          <div className="space-y-4 pl-3">
            {milestone.tasks.map((task) => (
              <TaskEditor
                key={task.id}
                task={task}
                projects={projects}
                otherTasks={milestones
                  .slice(0, index + 1)
                  .flatMap((item) => item.tasks)
                  .filter((item) => item.id !== task.id)}
                onChange={(change) =>
                  update(milestone.id, { tasks: replace(milestone.tasks, task.id, change) })
                }
                onRemove={
                  milestone.tasks.length > 1
                    ? () => setMilestones((current) => removeReferences(current, [task.id]))
                    : undefined
                }
              />
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              onClick={() =>
                update(milestone.id, { tasks: [...milestone.tasks, makeTask(firstProject)] })
              }
            >
              添加单仓任务
            </Button>
            {milestones.length > 1 && (
              <Button
                type="button"
                size="sm"
                onClick={() =>
                  setMilestones((current) =>
                    removeReferences(
                      current.filter(({ id }) => id !== milestone.id),
                      milestone.tasks.map(({ id }) => id)
                    )
                  )
                }
              >
                移除此里程碑
              </Button>
            )}
          </div>
        </fieldset>
      ))}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          disabled={busy}
          onClick={() => setMilestones((current) => [...current, makeMilestone(firstProject)])}
        >
          添加里程碑
        </Button>
        <Button size="sm" variant="primary" type="submit" disabled={busy || !projects.length}>
          提交计划草案
        </Button>
      </div>
    </form>
  );
}
