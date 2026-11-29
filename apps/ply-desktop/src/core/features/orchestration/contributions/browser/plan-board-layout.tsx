import { isSupportedAgentProviderId } from '@ply/plugins/agents/types';
import {
  Badge,
  type BadgeTone,
  Button,
  Dialog,
  Heading,
  Spinner,
  Tabs,
} from '@ply/ui/react/primitives';
import { Check, GitBranch, MessageCircleQuestion, Pause, Play, Workflow } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import {
  isReady,
  type AgentRole,
  type ProjectRequirementNode,
  type RequirementIntakeJob,
  type ProjectRequirement,
} from '../../api/model';
import type { InputRequests } from '../../browser/use-input-requests';
import { dependencyLanes } from '../../browser/workbench-step-layout';

export type PlanAction = 'start' | 'pause';
const statusText = {
  pending: '等待依赖',
  running: '执行中',
  paused: '已暂停',
  completed: '已完成',
  failed: '失败',
};

function hasPendingRequest(node: ProjectRequirementNode, requests?: ReadonlySet<string>) {
  return Boolean(node.conversationId && requests?.has(node.conversationId));
}

function requirementStatus(plan: ProjectRequirement, requests?: InputRequests) {
  const total = plan.nodes.length;
  const completed = plan.nodes.filter((node) => node.status === 'completed').length;
  let tone: BadgeTone = 'neutral';
  let label = '未开始';
  if (!total) {
    label = '空工作流';
  } else if (plan.nodes.some((node) => hasPendingRequest(node, requests?.pendingQuestions))) {
    [tone, label] = ['warning', '有问询待回答'];
  } else if (plan.nodes.some((node) => hasPendingRequest(node, requests?.awaitingInput))) {
    [tone, label] = ['warning', '需要输入'];
  } else if (plan.nodes.some((node) => node.status === 'failed')) {
    [tone, label] = ['error', '有失败节点'];
  } else if (plan.nodes.some((node) => node.status === 'running')) {
    [tone, label] = ['info', '执行中'];
  } else if (plan.nodes.some((node) => node.status === 'paused')) {
    [tone, label] = ['warning', '已暂停'];
  } else if (completed === total) {
    [tone, label] = ['success', '已完成'];
  } else if (completed > 0) {
    label = '待继续';
  }
  return { total, completed, tone, label };
}

function RequirementSummary({ plan }: { plan: Pick<ProjectRequirement, 'title' | 'requirement'> }) {
  if (plan.requirement === plan.title) return null;
  const summary = plan.requirement.replace(/\s+/g, ' ');
  const long = summary.length > 160 || plan.requirement.split('\n').length > 3;
  return (
    <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
      <p className="max-w-prose text-sm leading-relaxed break-words whitespace-pre-wrap text-foreground-muted">
        {long ? summary.slice(0, 160).trimEnd() + '…' : plan.requirement}
      </p>
      {long && (
        <Dialog.Root>
          <Dialog.Trigger render={<Button variant="link" />}>查看全文</Dialog.Trigger>
          <Dialog.Content>
            <Dialog.Header>
              <Dialog.Title>{plan.title}</Dialog.Title>
            </Dialog.Header>
            <Dialog.Body maxHeight="60vh">
              <p className="text-sm break-words whitespace-pre-wrap">{plan.requirement}</p>
            </Dialog.Body>
          </Dialog.Content>
        </Dialog.Root>
      )}
    </div>
  );
}

export function PendingRequirement({
  job,
  templateName,
  retrying,
  readOnlyReason,
  onRetry,
}: {
  job: RequirementIntakeJob;
  templateName?: string;
  retrying: boolean;
  readOnlyReason?: string;
  onRetry: () => void;
}) {
  return (
    <section
      aria-label={job.title}
      className="min-w-0 rounded-xl border border-border bg-background"
    >
      <header className="flex min-w-0 flex-col gap-2.5 px-3.5 pt-3 pb-1">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-1.5">
          <Heading level={3} className="min-w-0 truncate" title={job.title}>
            {job.title}
          </Heading>
          {templateName && <Badge tone="neutral">{templateName}</Badge>}
        </div>
        <RequirementSummary plan={job} />
      </header>
      <div className="p-3.5">
        <RequirementAnalysis
          job={job}
          retrying={retrying}
          readOnlyReason={readOnlyReason}
          onRetry={onRetry}
        />
      </div>
    </section>
  );
}

export function RequirementAnalysis({
  job,
  retrying = false,
  readOnlyReason,
  onRetry,
}: {
  job: RequirementIntakeJob;
  retrying?: boolean;
  readOnlyReason?: string;
  onRetry?: () => void;
}) {
  const saving = Boolean(job.result);
  const status = job.status;
  const running = status === 'running';
  const failed = status === 'failed';
  const label = running
    ? saving
      ? '正在保存需求'
      : '分析中'
    : failed
      ? saving
        ? '保存需求失败'
        : '分析失败'
      : '已完成';

  return (
    <div
      role="group"
      aria-label="需求分析 Agent 任务"
      className="flex min-w-0 flex-col gap-2 rounded-lg border border-border bg-background-secondary p-3"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <h4 className="text-sm font-medium">需求分析</h4>
        <span className="text-xs text-foreground-muted">Agent：{job.execution.provider}</span>
        <Badge tone={failed ? 'error' : running ? 'info' : 'success'} aria-live="polite">
          {running ? <Spinner size="sm" /> : status === 'completed' ? <Check aria-hidden /> : null}
          {label}
        </Badge>
        {failed && onRetry && (
          <Button
            type="button"
            variant="secondary"
            size="xs"
            className="ml-auto"
            disabled={retrying || Boolean(readOnlyReason)}
            title={readOnlyReason}
            onClick={onRetry}
          >
            {retrying ? '正在重试…' : saving ? '重试保存需求' : '重试需求分析'}
          </Button>
        )}
      </div>
      {job.result && (
        <div className="space-y-1 text-xs text-foreground-muted">
          <p className="break-words">任务标题：{job.result.title}</p>
          <p className="break-words">
            建议分支：<code>{job.result.branch}</code>
          </p>
        </div>
      )}
      {failed && job.error && (
        <p
          role="alert"
          className="max-h-24 overflow-auto text-xs break-words text-foreground-destructive"
        >
          {job.error}
        </p>
      )}
    </div>
  );
}

export function RequirementDetail({
  plan,
  requests,
  deleting,
  onDelete,
  children,
}: {
  plan: ProjectRequirement;
  requests?: InputRequests;
  deleting: boolean;
  onDelete?: () => Promise<boolean>;
  children: ReactNode;
}) {
  const status = requirementStatus(plan, requests);
  const running = plan.nodes.some((node) => node.status === 'running');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const source = plan.sourceBranch;
  const branch =
    source.type === 'remote' ? source.remote.name + '/' + source.branch : source.branch;

  return (
    <section
      aria-label={plan.title}
      className="min-w-0 rounded-xl border border-border bg-background"
    >
      <header className="flex min-w-0 flex-col gap-2.5 px-3.5 pt-3 pb-1">
        <div className="flex min-w-0 flex-wrap items-start justify-between gap-2.5">
          <div className="flex min-w-0 flex-1 basis-44 flex-col gap-1">
            <Heading level={3} className="truncate" title={plan.title}>
              {plan.title}
            </Heading>
            <div className="flex min-w-0 items-center gap-1.5 text-xs text-foreground-muted">
              <GitBranch className="size-3.5 shrink-0" aria-hidden />
              <span className="truncate" title={branch}>
                原始分支：{branch}
              </span>
            </div>
          </div>
          {onDelete && (
            <Dialog.Root open={confirmDelete} onOpenChange={setConfirmDelete}>
              <Dialog.Trigger
                render={<Button variant="secondary" size="xs" disabled={running || deleting} />}
                title={running ? '请先暂停需求中正在运行的节点' : undefined}
              >
                删除需求
              </Dialog.Trigger>
              <Dialog.Content>
                <Dialog.Header>
                  <Dialog.Title>删除需求</Dialog.Title>
                </Dialog.Header>
                <Dialog.Body>删除后，已创建的项目任务、工作树和分支都会保留。</Dialog.Body>
                <Dialog.Footer>
                  <Dialog.Close render={<Button variant="secondary" size="sm" />}>
                    取消
                  </Dialog.Close>
                  <Button
                    variant="destructive"
                    size="sm"
                    disabled={running || deleting}
                    onClick={() => {
                      void onDelete().then((success) => {
                        if (success) setConfirmDelete(false);
                      });
                    }}
                  >
                    {deleting ? '删除中…' : '确认删除需求'}
                  </Button>
                </Dialog.Footer>
              </Dialog.Content>
            </Dialog.Root>
          )}
        </div>
        <RequirementSummary plan={plan} />
      </header>
      <div className="flex min-w-0 flex-col gap-2.5 p-3.5">
        <div className="flex flex-wrap items-center gap-2">
          <Workflow aria-hidden className="size-4 shrink-0 text-foreground-muted" />
          <h4 className="text-sm font-medium">工作流</h4>
          <Badge tone={status.tone}>{status.label}</Badge>
          {status.total > 0 && (
            <span className="ml-auto text-xs text-foreground-muted tabular-nums">
              {status.completed} / {status.total} 已完成
            </span>
          )}
        </div>
        {children}
      </div>
    </section>
  );
}

export function PlanStepTabs({
  plan,
  roles,
  busy,
  readOnlyReason,
  providerReady,
  requests,
  onOpen,
  onAction,
}: {
  plan: ProjectRequirement;
  roles: readonly AgentRole[];
  busy: boolean;
  readOnlyReason?: string;
  providerReady: (provider: string) => boolean;
  requests?: InputRequests;
  onOpen: (node: ProjectRequirementNode) => void;
  onAction: (action: PlanAction, node?: ProjectRequirementNode) => void;
}) {
  const [selectedId, setSelectedId] = useState<string>();
  const nodes = dependencyLanes(plan.nodes, (node) => node.deps).flat();
  const currentId = nodes.some((node) => node.id === selectedId) ? selectedId : nodes[0]?.id;
  if (!currentId) return null;

  return (
    <Tabs.Root
      value={currentId}
      onValueChange={(value) => {
        if (typeof value === 'string') setSelectedId(value);
      }}
      className="min-w-0 space-y-2"
    >
      <Tabs.List aria-label="需求步骤" activateOnFocus className="max-w-full flex-wrap px-1">
        {nodes.map((node) => {
          const question = hasPendingRequest(node, requests?.pendingQuestions);
          const waiting = hasPendingRequest(node, requests?.awaitingInput);
          return (
            <Tabs.Tab key={node.id} value={node.id} title={node.title} className="max-w-48 min-w-0">
              <span
                data-current={currentId === node.id}
                className="min-w-0 truncate rounded-sm px-2 py-0.5 text-xs text-foreground-muted data-[current=true]:bg-background-secondary-2 data-[current=true]:font-medium data-[current=true]:text-foreground"
              >
                {node.title}
              </span>
              {(question || waiting) && (
                <span className="shrink-0 text-xs text-foreground-warning">
                  {question ? '问询' : '待输入'}
                </span>
              )}
            </Tabs.Tab>
          );
        })}
      </Tabs.List>
      {nodes.map((node) => (
        <Tabs.Panel key={node.id} value={node.id} className="group/legacy-step-panel">
          <PlanStep
            plan={plan}
            node={node}
            role={roles.find((role) => role.id === node.roleId)?.name ?? node.roleId}
            busy={busy}
            readOnlyReason={readOnlyReason}
            providerReady={providerReady}
            requests={requests}
            onOpen={onOpen}
            onAction={onAction}
          />
        </Tabs.Panel>
      ))}
    </Tabs.Root>
  );
}

function PlanStep({
  plan,
  node,
  role,
  busy,
  readOnlyReason,
  providerReady,
  requests,
  onOpen,
  onAction,
}: {
  plan: ProjectRequirement;
  node: ProjectRequirementNode;
  role: string;
  busy: boolean;
  readOnlyReason?: string;
  providerReady: (provider: string) => boolean;
  requests?: InputRequests;
  onOpen: (node: ProjectRequirementNode) => void;
  onAction: (action: PlanAction, node: ProjectRequirementNode) => void;
}) {
  const ready = isReady(plan, node);
  const running = node.status === 'running';
  const waiting = hasPendingRequest(node, requests?.awaitingInput);
  const question = hasPendingRequest(node, requests?.pendingQuestions);
  const label = waiting
    ? '需要你输入'
    : ready && node.status === 'pending'
      ? '可执行'
      : statusText[node.status];
  const tone =
    waiting || node.status === 'paused'
      ? 'warning'
      : node.status === 'failed'
        ? 'error'
        : running
          ? 'info'
          : node.status === 'completed' || ready
            ? 'success'
            : 'neutral';
  const dependencies = node.deps.map(
    (id) => plan.nodes.find((candidate) => candidate.id === id)?.title ?? id
  );
  const unavailableReason = !isSupportedAgentProviderId(node.execution.provider)
    ? '原 Agent 已不再受支持'
    : !providerReady(node.execution.provider)
      ? '需要安装 ' + node.execution.provider
      : undefined;
  const actionReason = readOnlyReason ?? (running ? undefined : unavailableReason);

  return (
    <div className="grid min-w-0 gap-3 rounded-lg bg-background-secondary px-4 py-3 group-focus-visible/legacy-step-panel:ring-2 group-focus-visible/legacy-step-panel:ring-border-primary">
      <header className="flex min-w-0 flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 space-y-0.5">
          <h5 className="text-sm font-semibold wrap-anywhere">{node.title}</h5>
          <p className="text-xs break-words text-foreground-muted">{role}</p>
        </div>
        <div aria-live="polite" className="flex shrink-0 items-center">
          {question ? (
            <Button
              type="button"
              variant="ghost"
              size="text"
              aria-label={`回答问询：${node.title}`}
              disabled={Boolean(readOnlyReason)}
              title={readOnlyReason}
              onClick={() => onOpen(node)}
            >
              <Badge tone="warning">
                <MessageCircleQuestion aria-hidden />
                回答问询
              </Badge>
            </Button>
          ) : (
            <Badge tone={tone}>
              {waiting ? (
                <MessageCircleQuestion aria-hidden />
              ) : node.status === 'completed' ? (
                <Check aria-hidden />
              ) : null}
              {label}
            </Badge>
          )}
        </div>
      </header>
      <dl className="flex flex-wrap gap-x-2 gap-y-1 text-xs">
        <dt className="text-foreground-muted">前置步骤</dt>
        <dd className="min-w-0 break-words">{dependencies.join('、') || '无'}</dd>
      </dl>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="ghost"
          size="xs"
          aria-label={`打开对话：${node.title}${waiting && !question ? '，需要你输入' : ''}`}
          disabled={Boolean(readOnlyReason)}
          title={readOnlyReason}
          onClick={() => onOpen(node)}
        >
          打开对话
        </Button>
        {(ready || running) && (
          <Button
            type="button"
            variant="secondary"
            size="xs"
            disabled={busy || Boolean(actionReason)}
            title={actionReason}
            onClick={() => onAction(running ? 'pause' : 'start', node)}
          >
            {running ? <Pause aria-hidden /> : <Play aria-hidden />}
            {running
              ? '暂停'
              : node.status === 'paused'
                ? '继续'
                : node.status === 'failed'
                  ? '重试'
                  : '执行'}
          </Button>
        )}
      </div>
    </div>
  );
}
