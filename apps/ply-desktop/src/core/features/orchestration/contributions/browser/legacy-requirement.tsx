import { EmptyState } from '@ply/ui/react/components';
import { Badge, Button, Spinner, Tabs } from '@ply/ui/react/primitives';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { taskViewDef } from '@core/features/tasks/contributions/views';
import { useNavigate } from '@core/primitives/navigation/browser/navigation-hooks';
import { getOrchestrationClient } from '../../api/client';
import type { ProjectRequirement, ProjectRequirementNode } from '../../api/model';
import { dependencyLanes } from '../../browser/workbench-step-layout';

const statuses = {
  pending: { label: '未执行', tone: 'neutral' },
  running: { label: '最后记录为执行中', tone: 'info' },
  paused: { label: '已暂停', tone: 'warning' },
  completed: { label: '已完成', tone: 'success' },
  failed: { label: '失败', tone: 'error' },
} as const;

export function LegacyRequirement({
  projectId,
  requirementId,
}: {
  projectId: string;
  requirementId: string;
}) {
  const query = useQuery({
    queryKey: ['orchestration', 'legacy-requirement', projectId, requirementId],
    queryFn: async () =>
      (await getOrchestrationClient()).loadLegacyRequirement({
        projectId,
        graphId: requirementId,
      }),
    retry: false,
  });

  if (query.isPending) {
    return (
      <div
        role="status"
        className="flex flex-1 items-center justify-center gap-2 text-sm text-foreground-muted"
      >
        <Spinner size="sm" />
        正在读取历史需求…
      </div>
    );
  }
  if (query.error) {
    return (
      <EmptyState
        bare
        role="alert"
        label="无法读取历史需求"
        description={query.error.message}
        action={
          <Button variant="secondary" size="sm" onClick={() => void query.refetch()}>
            重试读取
          </Button>
        }
      />
    );
  }
  if (!query.data) return <EmptyState bare label="找不到历史需求" />;
  return <LegacyRequirementDetail key={query.data.id} plan={query.data} />;
}

function LegacyRequirementDetail({ plan }: { plan: ProjectRequirement }) {
  const { navigate } = useNavigate();
  const [selectedId, setSelectedId] = useState<string>();
  const nodes = dependencyLanes(plan.nodes, (node) => node.deps).flat();
  const currentId = nodes.some((node) => node.id === selectedId) ? selectedId : nodes[0]?.id;
  const source = plan.sourceBranch;
  const branch =
    source.type === 'remote' ? source.remote.name + '/' + source.branch : source.branch;

  function openTask(taskId: string) {
    navigate(taskViewDef({ projectId: plan.projectId, taskId }));
  }

  return (
    <section
      aria-label="历史项目编排"
      className="min-h-0 min-w-0 flex-1 space-y-4 overflow-y-auto px-3.5 py-3"
    >
      <header className="space-y-2">
        <p className="text-xs text-foreground-muted">历史需求仅供查看，不再执行项目级流程。</p>
        <p className="text-xs break-words text-foreground-muted">
          原始分支：<code>{branch}</code>
        </p>
        {plan.suggestedBranch && (
          <p className="text-xs break-words text-foreground-muted">
            建议分支：<code>{plan.suggestedBranch}</code>
          </p>
        )}
      </header>
      {currentId && (
        <Tabs.Root
          value={currentId}
          onValueChange={(value) => {
            if (typeof value === 'string') setSelectedId(value);
          }}
          className="min-w-0 space-y-2"
        >
          <Tabs.List aria-label="需求步骤" activateOnFocus className="max-w-full flex-wrap px-1">
            {nodes.map((node) => (
              <Tabs.Tab
                key={node.id}
                value={node.id}
                title={node.title}
                className="max-w-48 min-w-0"
              >
                <span
                  data-current={currentId === node.id}
                  className="min-w-0 truncate rounded-sm px-2 py-0.5 text-xs text-foreground-muted data-[current=true]:bg-background-secondary-2 data-[current=true]:font-medium data-[current=true]:text-foreground"
                >
                  {node.title}
                </span>
              </Tabs.Tab>
            ))}
          </Tabs.List>
          {nodes.map((node) => (
            <Tabs.Panel key={node.id} value={node.id} className="group/legacy-step-panel">
              <LegacyStep node={node} nodes={nodes} openTask={openTask} />
            </Tabs.Panel>
          ))}
        </Tabs.Root>
      )}
    </section>
  );
}

function LegacyStep({
  node,
  nodes,
  openTask,
}: {
  node: ProjectRequirementNode;
  nodes: ProjectRequirementNode[];
  openTask: (taskId: string) => void;
}) {
  const status = statuses[node.status];
  const deps = node.deps.map((id) => nodes.find((candidate) => candidate.id === id)?.title ?? id);
  const taskId = node.taskId;
  return (
    <div className="grid min-w-0 gap-3 rounded-lg bg-background-secondary px-4 py-3 group-focus-visible/legacy-step-panel:ring-2 group-focus-visible/legacy-step-panel:ring-border-primary">
      <header className="flex min-w-0 flex-wrap items-start justify-between gap-2">
        <h4 className="text-sm font-semibold wrap-anywhere">{node.title}</h4>
        <Badge tone={status.tone}>{status.label}</Badge>
      </header>
      <dl className="flex flex-wrap gap-x-2 gap-y-1 text-xs">
        <dt className="text-foreground-muted">前置步骤</dt>
        <dd className="min-w-0 break-words">{deps.join('、') || '无'}</dd>
      </dl>
      {node.output && (
        <p className="max-w-prose text-sm break-words whitespace-pre-wrap">{node.output}</p>
      )}
      {taskId && (
        <div>
          <Button type="button" variant="ghost" size="xs" onClick={() => openTask(taskId)}>
            打开已有任务
          </Button>
        </div>
      )}
    </div>
  );
}
