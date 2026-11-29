import { EmptyState } from '@ply/ui/react/components';
import { Button, Checkbox, Input, Select, Spinner, Tabs } from '@ply/ui/react/primitives';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { observer } from 'mobx-react-lite';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  getProjectStore,
  projectData,
} from '@core/features/projects/api/browser/stores/project-selectors';
import { getHostClient } from '@core/primitives/desktop-host/browser/host-client';
import { getOrchestrationClient, type OrchestrationClient } from '../api/client';
import { allRequirementsEventKey } from '../api/contract';
import type { TemplateNode } from '../api/plugins/graph';
import { refSchema, type Json } from '../api/plugins/protocol';
import {
  candidateSetSchema,
  developmentPlanSchema,
  taskConfigSchema,
  testPlanSchema,
  type DevelopmentPlan,
} from '../api/plugins/schemas';
import type { WorkbenchAction, WorkbenchDetail } from '../api/workbench-contract';
import {
  activeWorkflowAttempt,
  currentWorkflowArchive,
  refKey,
  selectedWorkflowDelivery,
  type WorkflowDelivery,
  type WorkflowState,
} from '../api/workflow-state';
import {
  downloadWorkbenchReport,
  WorkbenchDeliveryEvidence,
  WorkbenchEvidence,
  WorkbenchRef,
  workbenchDate,
  type ArtifactIndex,
} from './workbench-evidence';
import { WorkbenchForm } from './workbench-form';
import { WorkbenchAttemptHistory } from './workbench-history';
import { WorkbenchField, WorkbenchTextarea } from './workbench-plan-editor';
import { WorkbenchRollbackStatus } from './workbench-rollback-status';
import {
  dependencyLanes,
  layoutWorkbenchSteps,
  workflowDependencies,
} from './workbench-step-layout';

type Decide = Extract<WorkbenchAction, { kind: 'decide' }>;
type DecisionItems = Decide['items'];
type Invoke = (action: WorkbenchAction) => Promise<boolean>;
type Preview = Awaited<ReturnType<OrchestrationClient['workbenchPreview']>>;
type DetailWithWorkflow = WorkbenchDetail & { state: WorkflowState };
type ProjectBinding = WorkbenchDetail['projects'][number];

const detailKey = (id: string) => ['orchestration-workflow', id] as const;
const requirementStatusLabel: Record<WorkbenchDetail['status'], string> = {
  'not-started': '尚未开始',
  'in-progress': '进行中',
  archived: '已归档',
};

const types: Record<string, string> = {
  'ply.requirements': '需求分析',
  'ply.technical-design': '技术方案',
  'ply.test-design': '测试方案',
  'ply.development-plan': '开发计划',
  'ply.repo-task': '单仓开发',
  'ply.repo-integrate': '同仓整合',
  'ply.bundle-verify': '跨仓联调',
  'ply.milestone-gate': '里程碑签收',
  'ply.candidate-review': '需求级代码审查',
  'ply.manual-acceptance': '人工测试验收',
  'ply.archive': '归档',
};

const noteSurface = 'min-w-0 space-y-3 rounded-lg bg-background-secondary p-4';
const noteGrid = 'grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,22rem),1fr))] gap-3';

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

function nodeTitle(node: TemplateNode, projected?: string) {
  if (node.type === 'ply.repo-task') {
    const config = taskConfigSchema.safeParse(node.config);
    if (config.success) return config.data.goal;
  }
  return projected ?? types[node.type] ?? node.type;
}

const decisionItem = (delivery: WorkflowDelivery): DecisionItems[number] => ({
  nodeId: delivery.nodeId,
  deliveryId: delivery.id,
  ...(delivery.candidate ? { candidate: delivery.candidate } : {}),
});

function RequirementHeader({
  detail,
  projects,
  onSave,
}: {
  detail: WorkbenchDetail;
  projects: ReadonlyMap<string, string>;
  onSave: (values: { title: string; goal: string; revision: number }) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState<{ title: string; goal: string; revision: number }>();
  const [saving, setSaving] = useState(false);
  const goalLocked = !!detail.state?.attempts.length;
  return (
    <header className="space-y-3 px-1">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 space-y-2">
          <h2 className="text-xl font-semibold wrap-anywhere">{detail.title}</h2>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span
              data-status={detail.status}
              className="rounded-sm bg-background-secondary-2 px-2 py-0.5 font-medium data-[status=archived]:bg-background-success"
            >
              {requirementStatusLabel[detail.status]}
            </span>
            {detail.status === 'in-progress' && (
              <span className="wrap-anywhere text-foreground-muted">当前阶段：{detail.stage}</span>
            )}
          </div>
        </div>
        {!draft && (
          <Button
            size="sm"
            onClick={() =>
              setDraft({
                title: detail.title,
                goal: detail.goal,
                revision: detail.revision,
              })
            }
          >
            编辑需求
          </Button>
        )}
      </div>
      {draft ? (
        <form
          className="space-y-2"
          aria-label="编辑需求"
          onSubmit={async (event) => {
            event.preventDefault();
            if (saving) return;
            setSaving(true);
            try {
              if (await onSave(draft)) setDraft(undefined);
            } finally {
              setSaving(false);
            }
          }}
        >
          <WorkbenchField title="需求标题">
            <Input
              bare
              className="bg-background-secondary"
              required
              maxLength={255}
              value={draft.title}
              disabled={saving}
              onChange={(event) => setDraft({ ...draft, title: event.currentTarget.value })}
            />
          </WorkbenchField>
          <WorkbenchField title="交付目标">
            <WorkbenchTextarea
              readOnly={goalLocked}
              required
              value={draft.goal}
              onChange={(goal) => setDraft({ ...draft, goal })}
            />
          </WorkbenchField>
          {goalLocked && (
            <p className="text-xs text-foreground-muted">
              已经开工。修订交付目标请提交新版需求文档，避免覆盖历史输入。
            </p>
          )}
          <div className="flex gap-2">
            <Button type="submit" variant="primary" size="sm" disabled={saving}>
              保存需求
            </Button>
            <Button type="button" size="sm" disabled={saving} onClick={() => setDraft(undefined)}>
              取消编辑
            </Button>
          </div>
        </form>
      ) : (
        <p className="max-w-prose text-sm wrap-anywhere whitespace-pre-wrap">{detail.goal}</p>
      )}
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-foreground-muted">
        {detail.nextAction && <span>下一步：{detail.nextAction}</span>}
        {detail.template && (
          <span>
            锁定模板：{detail.template.id} v{detail.template.version}
          </span>
        )}
        {detail.strategy && (
          <span>{detail.strategy === 'mainline' ? '合入主干交付' : '独立分支交付'}</span>
        )}
      </div>
      <ul aria-label="参与仓库" className="space-y-2 text-sm">
        {detail.projects.map((project) => (
          <li key={project.projectId} className="space-y-1">
            <strong>{projects.get(project.repositoryId) ?? project.projectId}</strong>
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs break-all text-foreground-muted">
              {project.baselineCommit && (
                <span>
                  基线 <code>{project.baselineCommit}</code>
                </span>
              )}
              {project.integrationBranch && (
                <span>
                  需求分支 <code>{project.integrationBranch}</code>
                </span>
              )}
              {project.targetBranch && (
                <span>
                  目标分支 <code>{project.targetBranch}</code>
                </span>
              )}
              {!!project.modules?.length && <span>模块 {project.modules.join('、')}</span>}
            </div>
          </li>
        ))}
      </ul>
    </header>
  );
}

function decisionsFor(state: WorkflowState, nodeId: string) {
  const delivery = selectedWorkflowDelivery(state, nodeId);
  return delivery && state.decisions.find((decision) => decision.deliveryId === delivery.id);
}

function nodeStatus(state: WorkflowState, nodeId: string, canStart: boolean) {
  const attempt = activeWorkflowAttempt(state, nodeId);
  const delivery = selectedWorkflowDelivery(state, nodeId);
  const decision = decisionsFor(state, nodeId);
  if (state.reviews.some((review) => review.nodeId === nodeId)) return '待复核';
  if (attempt?.status === 'running') return '执行中';
  if (attempt?.status === 'waiting')
    return attempt.waiting?.request.kind === 'form' ? '待提交材料' : '后台执行中';
  if (attempt?.status === 'paused') return '暂停待核对';
  if (attempt?.status === 'cancelling') return '正在停止';
  if (attempt?.status === 'cancelled') return '本轮已停止';
  if (attempt?.status === 'failed') return '执行失败';
  if (decision?.kind === 'accepted') return '已签收';
  if (decision?.kind === 'returned') return '已退回';
  if (delivery?.check === 'needs-work') return '需要返工';
  if (delivery?.check === 'pass') return '交付已验证';
  return canStart ? '可开始' : '待前置交付';
}

function RollbackForm({
  node,
  titleById,
  selectedByNode,
  revision,
  deliveries,
  selectedId,
  busy,
  load,
  onConfirm,
  onClose,
}: {
  node: TemplateNode;
  titleById: (id: string) => string;
  selectedByNode: Readonly<Record<string, string>>;
  revision: number;
  deliveries: WorkflowDelivery[];
  selectedId?: string;
  busy: boolean;
  load: (nodeId: string, toDeliveryId: string | null) => Promise<Preview>;
  onConfirm: (action: WorkbenchAction) => Promise<boolean>;
  onClose: () => void;
}) {
  const [target, setTarget] = useState<string | null>(null);
  const [preview, setPreview] = useState<Preview>();
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState('');
  const stale = preview && preview.revision !== revision;
  const prior = deliveries.filter(
    (delivery) => delivery.id !== selectedId && delivery.check === 'pass'
  );
  return (
    <section className="space-y-2" aria-label="回退预览">
      <div className="flex flex-wrap items-center gap-2">
        <Select.Root
          value={target ?? 'before-start'}
          onValueChange={(value) => {
            setTarget(value && value !== 'before-start' ? value : null);
            setPreview(undefined);
            setError('');
          }}
        >
          <Select.Trigger
            aria-label="回退到"
            className="border-transparent bg-background-secondary"
            disabled={checking || busy}
          >
            {target ? '交付版 ' + target : '回到开工前'}
          </Select.Trigger>
          <Select.Content>
            <Select.Item value="before-start">回到开工前</Select.Item>
            {prior.map((delivery) => (
              <Select.Item key={delivery.id} value={delivery.id}>
                {workbenchDate(delivery.createdAt)} · {delivery.id}
              </Select.Item>
            ))}
          </Select.Content>
        </Select.Root>
        <Button
          size="sm"
          disabled={checking || busy}
          onClick={async () => {
            setChecking(true);
            setPreview(undefined);
            setError('');
            try {
              setPreview(await load(node.id, target));
            } catch (error) {
              setError(errorText(error));
            } finally {
              setChecking(false);
            }
          }}
        >
          {checking ? '正在计算影响…' : '预览影响'}
        </Button>
        <Button size="sm" onClick={onClose} disabled={busy}>
          取消回退
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-sm">
          {error}
        </p>
      )}
      {stale && (
        <p role="status" className="text-sm">
          需求已有更新，请重新预览后再确认。
        </p>
      )}
      {preview && !stale && (
        <div className="space-y-2 text-sm">
          <p>回退会撤回本次采用的交付，旧报告、提交和会话历史仍保留。</p>
          {preview.nodes.some((id) => selectedByNode[id]) && (
            <div>
              <p>将撤回的交付版本：</p>
              <ul className="list-disc pl-5">
                {preview.nodes
                  .filter((id) => selectedByNode[id])
                  .map((id) => (
                    <li key={id}>
                      {titleById(id)} · <code className="break-all">{selectedByNode[id]}</code>
                    </li>
                  ))}
              </ul>
            </div>
          )}
          <p>
            需要复核的下游：
            {preview.nodes
              .filter((id) => id !== node.id)
              .map(titleById)
              .join('、') || '无'}
          </p>
          <p>待核对清理的临时工作树（有改动的不会删除）：</p>
          {preview.worktrees.length ? (
            <ul className="list-disc pl-5">
              {preview.worktrees.map((tree) => (
                <li key={tree}>
                  <code className="break-all">{tree}</code>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-foreground-muted">无</p>
          )}
          {!!preview.cleanup?.length && (
            <ul className="list-disc pl-5">
              {preview.cleanup.map((item) => (
                <li key={item.attemptId + '/' + (item.workspaceId ?? '')}>
                  {titleById(item.nodeId)}：{item.reason}
                </li>
              ))}
            </ul>
          )}
          <Button
            size="sm"
            variant="destructive"
            disabled={busy}
            onClick={async () => {
              if (
                await onConfirm({
                  kind: 'rollback',
                  nodeId: node.id,
                  revision: preview.revision,
                  toDeliveryId: target,
                })
              )
                onClose();
            }}
          >
            确认回退
          </Button>
        </div>
      )}
    </section>
  );
}

function NodeCard({
  node,
  detail,
  busy,
  commandError,
  execute,
  loadPreview,
  artifacts,
  projects,
  titleById,
  selectedForBatch,
  selectForBatch,
  nested,
}: {
  node: TemplateNode;
  detail: DetailWithWorkflow;
  busy: boolean;
  commandError?: string;
  execute: Invoke;
  loadPreview: (nodeId: string, toDeliveryId: string | null) => Promise<Preview>;
  artifacts: ArtifactIndex;
  projects: ReadonlyMap<string, string>;
  titleById: (id: string) => string;
  selectedForBatch: boolean;
  selectForBatch: (deliveryId: string, value: boolean) => void;
  nested: boolean;
}) {
  const { state } = detail;
  const attempt = activeWorkflowAttempt(state, node.id);
  const selected = selectedWorkflowDelivery(state, node.id);
  const deliveries = state.deliveries.filter((item) => item.nodeId === node.id).reverse();
  const actions = detail.availableActions[node.id];
  const waiting = attempt?.waiting;
  const request = waiting?.request;
  const review = state.reviews.find((item) => item.nodeId === node.id);
  const task = detail.nativeTaskByNode?.[node.id];
  const [note, setNote] = useState('');
  const [reason, setReason] = useState('');
  const [showRollback, setShowRollback] = useState(false);
  const [openError, setOpenError] = useState('');
  const [openingTask, setOpeningTask] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState('');
  const canExport =
    detail.status === 'archived' &&
    node.type === 'ply.archive' &&
    currentWorkflowArchive(state)?.delivery.nodeId === node.id;
  // Reuse a request token after transport errors so the host can safely replay the event.
  const formEvent = useRef<{ request: string; value: string; id: string } | undefined>(undefined);
  const formProjects = detail.projects.map((binding) => ({
    id: binding.repositoryId,
    name: projects.get(binding.repositoryId) ?? binding.projectId,
  }));
  const inputScenarios = Object.values(attempt?.inputs ?? {})
    .flatMap((binding) => binding)
    .flatMap((ref) =>
      ref.kind === 'test.plan'
        ? (testPlanSchema.safeParse(artifacts.get(refKey(ref))?.value).data?.scenarios ?? [])
        : []
    );
  const previous = deliveries
    .flatMap((delivery) => Object.values(delivery.outputs).flat())
    .find(
      (ref) =>
        request?.kind === 'form' &&
        ref.kind === request.schema.kind &&
        ref.schemaVersion === request.schema.schemaVersion
    );
  const checkpoint = waiting && artifacts.get(refKey(waiting.checkpoint))?.value;
  const suggestion =
    checkpoint && typeof checkpoint === 'object' && !Array.isArray(checkpoint)
      ? checkpoint.suggestion
      : undefined;
  const draft = suggestion ?? (previous && artifacts.get(refKey(previous))?.value);
  const actual =
    node.type === 'ply.archive' &&
    request?.kind === 'form' &&
    checkpoint &&
    typeof checkpoint === 'object' &&
    !Array.isArray(checkpoint)
      ? refSchema.safeParse(checkpoint.actual).data
      : undefined;
  const signed = attempt?.inputs.bundle?.[0];
  const actualSet =
    actual && candidateSetSchema.safeParse(artifacts.get(refKey(actual))?.value).data;
  const signedSet =
    signed && candidateSetSchema.safeParse(artifacts.get(refKey(signed))?.value).data;
  const changed =
    actualSet && signedSet
      ? new Set(
          signedSet.candidates
            .filter(
              ({ repositoryId, commit }) =>
                actualSet.candidates.find((entry) => entry.repositoryId === repositoryId)
                  ?.commit !== commit
            )
            .map(({ repositoryId }) => repositoryId)
        )
      : null;
  const scenarios = changed
    ? inputScenarios.filter(({ repositoryIds }) => repositoryIds.some((id) => changed.has(id)))
    : inputScenarios;

  async function submit(value: Json) {
    if (!attempt || request?.kind !== 'form') return false;
    const key = attempt.id + '/' + request.id;
    const data = JSON.stringify(value);
    if (
      !formEvent.current ||
      formEvent.current.request !== key ||
      formEvent.current.value !== data
    ) {
      formEvent.current = { request: key, value: data, id: crypto.randomUUID() };
    }
    return execute({
      kind: 'resume',
      nodeId: node.id,
      attemptId: attempt.id,
      requestId: request.id,
      eventId: formEvent.current.id,
      value,
    });
  }

  async function decide(decision: Decide['decision']) {
    if (!selected) return;
    if (await execute({ kind: 'decide', decision, items: [decisionItem(selected)], note }))
      setNote('');
  }

  const title = titleById(node.id);
  const dependencies = workflowDependencies(node);
  const status = canExport
    ? '归档完成'
    : node.type === 'ply.archive' && selected && !attempt && actions?.start
      ? '待重新核对'
      : nodeStatus(state, node.id, !!actions?.start);
  const tone =
    canExport || status === '已签收' || status === '交付已验证'
      ? 'success'
      : actions?.start || attempt?.status === 'running' || attempt?.status === 'waiting'
        ? 'active'
        : 'neutral';
  const Heading = nested ? 'h5' : 'h3';

  return (
    <article
      aria-label={title}
      className={nested ? 'min-w-0 space-y-3 rounded-md bg-background p-3' : noteSurface}
    >
      <header className="space-y-2">
        <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <Heading className="min-w-0 text-sm font-semibold wrap-anywhere">{title}</Heading>
          <span
            data-tone={tone}
            className="rounded-sm px-2 py-0.5 text-xs text-foreground-muted data-[tone=active]:bg-background-secondary-2 data-[tone=active]:text-foreground data-[tone=success]:bg-background-success data-[tone=success]:text-foreground"
          >
            {status}
          </span>
        </div>
        {dependencies.size > 0 && (
          <p className="text-xs wrap-anywhere text-foreground-muted">
            前置：
            {Array.from(
              dependencies,
              ([id, gate]) =>
                titleById(id) +
                (gate === 'accepted' ? '（签收）' : gate === 'checked' ? '（验证）' : '（交付）')
            ).join('、')}
          </p>
        )}
        <p className="text-xs wrap-anywhere text-foreground-muted">
          {node.scope.repositoryId && (
            <>{projects.get(node.scope.repositoryId) ?? node.scope.repositoryId} · </>
          )}
          <code>
            {node.type}@{node.version}
          </code>
        </p>
      </header>
      {actions?.pluginEnabled === false && (
        <p className="text-sm text-foreground-muted">
          此插件已禁用。要执行此节点，请在设置中启用「{detail.nodeTitles[node.id] ?? node.type}」。
        </p>
      )}
      {commandError && (
        <p role="alert" className="text-sm break-words">
          {commandError}
        </p>
      )}
      {waiting && (
        <p role="status" className="text-sm">
          {waiting.reason}
        </p>
      )}
      {waiting && signed && signedSet && (
        <div className="space-y-2 text-sm">
          <p className="text-xs text-foreground-muted">
            {actualSet ? '原签收候选：' : '对应候选：'} <WorkbenchRef ref={signed} />
          </p>
          <WorkbenchEvidence value={signedSet} projectNames={projects} />
          {actual && actualSet && (
            <>
              <p className="text-xs text-foreground-muted">
                需要复验的实际组合： <WorkbenchRef ref={actual} />
              </p>
              <WorkbenchEvidence value={actualSet} projectNames={projects} />
            </>
          )}
        </div>
      )}
      {attempt?.failure && (
        <div role="alert" className="space-y-1 text-sm">
          <p>
            {attempt.failure.message}（{attempt.failure.code}）
          </p>
          {attempt.failure.evidence.map((ref) => {
            const artifact = artifacts.get(refKey(ref));
            return (
              <div key={refKey(ref)}>
                <WorkbenchRef ref={ref} />
                {artifact && <WorkbenchEvidence value={artifact.value} projectNames={projects} />}
              </div>
            );
          })}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2 empty:hidden">
        {actions?.start && (
          <Button
            size="sm"
            variant="primary"
            disabled={busy}
            onClick={() => void execute({ kind: 'start', nodeId: node.id })}
          >
            {node.type === 'ply.archive' ? '核对交付并归档' : '开始'}
          </Button>
        )}
        {task && (
          <Button
            size="sm"
            disabled={openingTask}
            onClick={async () => {
              setOpenError('');
              setOpeningTask(true);
              try {
                const client = await getHostClient();
                const result = await client.openTaskWindow({
                  projectId: task.projectId,
                  taskId: task.taskId,
                  ...(task.conversationId ? { conversationId: task.conversationId } : {}),
                });
                if (!result.success) setOpenError(result.error ?? '无法打开任务 IDE。');
              } catch (error) {
                setOpenError(errorText(error));
              } finally {
                setOpeningTask(false);
              }
            }}
          >
            打开任务 IDE
          </Button>
        )}
        {actions?.cancel && attempt && (
          <Button
            size="sm"
            disabled={busy}
            onClick={() => void execute({ kind: 'cancel', nodeId: node.id, attemptId: attempt.id })}
          >
            停止本轮
          </Button>
        )}
        {attempt?.status === 'paused' && actions?.pluginEnabled !== false && (
          <Button size="sm" disabled={busy} onClick={() => void execute({ kind: 'recover' })}>
            核对后台执行
          </Button>
        )}
        {actions?.rollback && !showRollback && (
          <Button size="sm" disabled={busy} onClick={() => setShowRollback(true)}>
            回退预览
          </Button>
        )}
      </div>
      {canExport && (
        <Button
          size="sm"
          disabled={exporting}
          onClick={async () => {
            setExporting(true);
            setExportError('');
            try {
              const report = await (
                await getOrchestrationClient()
              ).workbenchExport({ id: detail.id });
              downloadWorkbenchReport(report);
            } catch (error) {
              setExportError(errorText(error));
            } finally {
              setExporting(false);
            }
          }}
        >
          导出归档报告
        </Button>
      )}
      {exportError && (
        <p role="alert" className="text-sm">
          {exportError}
        </p>
      )}
      {openError && (
        <p role="alert" className="text-sm">
          {openError}
        </p>
      )}
      {actions?.resume && request?.kind === 'form' && attempt && (
        <WorkbenchForm
          key={attempt.id + '/' + request.id}
          schema={request.schema}
          busy={busy}
          title={detail.title}
          projects={formProjects}
          scenarios={scenarios}
          draft={draft}
          onSubmit={submit}
        />
      )}
      {review && (
        <div className="space-y-1 text-sm">
          <p>
            <strong>上游输入已变更，待复核</strong> · {review.reason}
          </p>
          <ul>
            {review.changed.map((ref) => (
              <li key={refKey(ref)}>
                <WorkbenchRef ref={ref} />
              </li>
            ))}
          </ul>
        </div>
      )}
      {deliveries.map((delivery) => (
        <WorkbenchDeliveryEvidence
          key={delivery.id}
          delivery={delivery}
          decisions={state.decisions.filter((decision) => decision.deliveryId === delivery.id)}
          selected={delivery.id === selected?.id}
          artifacts={artifacts}
          projectNames={projects}
        />
      ))}
      {selected && (actions?.accept || actions?.return) && (
        <div className="space-y-2">
          <WorkbenchField title={actions.accept ? '签收备注（退回时必填）' : '退回原因'}>
            <WorkbenchTextarea value={note} onChange={setNote} />
          </WorkbenchField>
          <div className="flex flex-wrap items-center gap-2">
            {actions.accept && (
              <Button
                size="sm"
                variant="primary"
                disabled={busy}
                onClick={() => void decide('accept')}
              >
                {node.type === 'ply.development-plan' ? '批准此版计划' : '签收此版'}
              </Button>
            )}
            {actions.return && (
              <Button
                size="sm"
                disabled={busy || !note.trim()}
                onClick={() => void decide('return')}
              >
                退回此版
              </Button>
            )}
            {node.type === 'ply.repo-task' && actions.accept && (
              <label className="flex items-center gap-2 text-sm">
                <Checkbox
                  aria-label="选择此版用于批量签收"
                  checked={selectedForBatch}
                  disabled={busy}
                  onCheckedChange={(checked) => selectForBatch(selected.id, checked)}
                />
                选择此版用于批量签收
              </label>
            )}
          </div>
        </div>
      )}
      {(actions?.revise || actions?.reuse) && (
        <div className="space-y-2">
          <WorkbenchField title={review ? '复核意见' : '修订原因'}>
            <WorkbenchTextarea value={reason} onChange={setReason} />
          </WorkbenchField>
          <div className="flex flex-wrap gap-2">
            {actions.revise && (
              <Button
                size="sm"
                disabled={busy || !reason.trim()}
                onClick={async () => {
                  if (await execute({ kind: 'revise', nodeId: node.id, reason })) setReason('');
                }}
              >
                {node.type === 'ply.archive' ? '重新核对交付' : '开始新一轮'}
              </Button>
            )}
            {actions.reuse && (
              <Button
                size="sm"
                disabled={busy || !reason.trim()}
                onClick={async () => {
                  if (await execute({ kind: 'reuse', nodeId: node.id, reason })) setReason('');
                }}
              >
                沿用成果并记录理由
              </Button>
            )}
          </div>
          <p className="text-xs text-foreground-muted">
            开始新一轮会停止本轮作业，保留工作树与历史。新版本只会影响实际采用旧版的下游。
          </p>
        </div>
      )}
      {actions?.rollback && showRollback && (
        <RollbackForm
          node={node}
          titleById={titleById}
          selectedByNode={state.selected}
          revision={detail.revision}
          deliveries={deliveries}
          selectedId={selected?.id}
          busy={busy}
          load={loadPreview}
          onConfirm={execute}
          onClose={() => setShowRollback(false)}
        />
      )}
      {state.attempts
        .filter(
          (entry) =>
            entry.nodeId === node.id &&
            (!task || entry.id !== attempt?.id) &&
            state.operations.some((op) => op.attemptId === entry.id && op.service === 'repo.task')
        )
        .reverse()
        .map((entry) => (
          <WorkbenchAttemptHistory key={entry.id} requirementId={detail.id} attempt={entry} />
        ))}
      {state.revisions
        .filter((revision) => revision.nodeId === node.id)
        .map((revision, index) => (
          <p key={index} className="text-sm text-foreground-muted">
            {revision.kind === 'rollback' ? '回退' : '修订'} · {workbenchDate(revision.createdAt)} ·{' '}
            {revision.reason}
          </p>
        ))}
    </article>
  );
}

function getMilestone(entry: string, state: WorkflowState, artifacts: ArtifactIndex) {
  const planNode = state.template.nodes.find((node) => node.type === 'ply.development-plan');
  const delivery = planNode && selectedWorkflowDelivery(state, planNode.id);
  const ref =
    delivery &&
    Object.values(delivery.outputs)
      .flat()
      .find((ref) => ref.kind === 'development.plan');
  return ref
    ? developmentPlanSchema
        .safeParse(artifacts.get(refKey(ref))?.value)
        .data?.milestones.find(({ id }) => id === entry)
    : undefined;
}

function MilestoneGroup({
  title,
  milestone,
  children,
}: {
  title: string;
  milestone?: DevelopmentPlan['milestones'][number];
  children: ReactNode;
}) {
  return (
    <section aria-label={title} className="min-w-0 space-y-3">
      <h4 className="text-sm font-semibold wrap-anywhere">{title}</h4>
      {milestone && (
        <div className="space-y-1 text-sm wrap-anywhere">
          <p className="whitespace-pre-wrap">{milestone.goal}</p>
          <p className="text-foreground-muted">验收标准</p>
          <ul className="list-disc space-y-1 pl-5">
            {milestone.acceptance.map((criterion, index) => (
              <li key={index}>{criterion}</li>
            ))}
          </ul>
        </div>
      )}
      {children}
    </section>
  );
}

function WorkflowNodes({
  detail,
  projects,
  execute,
  pending,
  errors,
}: {
  detail: DetailWithWorkflow;
  projects: ReadonlyMap<string, string>;
  execute: Invoke;
  pending: ReadonlySet<string>;
  errors: Readonly<Record<string, string>>;
}) {
  const { state } = detail;
  const [batchSelected, setBatchSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [batchNotes, setBatchNotes] = useState<Record<string, string>>({});
  const artifacts = new Map(state.artifacts.map((artifact) => [refKey(artifact.ref), artifact]));
  const nodes = state.template.nodes;
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const titleById = (id: string) => {
    const node = byId.get(id);
    return node ? nodeTitle(node, detail.nodeTitles[id]) : id;
  };
  const { lanes, development } = layoutWorkbenchSteps(nodes);
  const steps = lanes.flat();
  const stepsWithTitles = steps.map((step) => ({
    step,
    title: step.kind === 'node' ? titleById(step.id) : step.title,
  }));
  const stepTitles = new Map(stepsWithTitles.map(({ step, title }) => [step.id, title]));
  function needsAttention(node: TemplateNode) {
    const attempt = activeWorkflowAttempt(state, node.id);
    const actions = detail.availableActions[node.id];
    return (
      (attempt && attempt.status !== 'delivered') ||
      actions?.start ||
      actions?.accept ||
      (actions?.return && selectedWorkflowDelivery(state, node.id)?.check === 'needs-work') ||
      decisionsFor(state, node.id)?.kind === 'returned' ||
      state.reviews.some((review) => review.nodeId === node.id)
    );
  }
  const archive = detail.status === 'archived' ? currentWorkflowArchive(state) : null;
  const suggestedTabId =
    (archive && steps.find((step) => step.id === archive.delivery.nodeId)?.tabId) ||
    steps.find((step) =>
      step.kind === 'node'
        ? needsAttention(step.node)
        : step.kind === 'development' && development.some(needsAttention)
    )?.tabId ||
    steps[0]?.tabId;
  const [tabs, setTabs] = useState(() => ({
    selected: suggestedTabId,
    visited: new Set(suggestedTabId ? [suggestedTabId] : []),
  }));
  const selectedTabId = steps.some((step) => step.tabId === tabs.selected)
    ? tabs.selected
    : suggestedTabId;
  const groups = new Map<string | undefined, TemplateNode[]>();
  for (const node of development) {
    const id = node.scope.milestoneId;
    const group = groups.get(id);
    if (group) group.push(node);
    else groups.set(id, [node]);
  }
  function selectForBatch(deliveryId: string, value: boolean) {
    setBatchSelected((ids) => {
      const next = new Set(ids);
      if (value) next.add(deliveryId);
      else next.delete(deliveryId);
      return next;
    });
  }
  function nodeCard(node: TemplateNode, nested: boolean) {
    const selected = selectedWorkflowDelivery(state, node.id);
    return (
      <NodeCard
        key={node.id}
        node={node}
        detail={detail}
        nested={nested}
        busy={pending.has(node.id) || pending.has('*')}
        commandError={errors[node.id]}
        execute={execute}
        artifacts={artifacts}
        projects={projects}
        titleById={titleById}
        selectedForBatch={!!selected && batchSelected.has(selected.id)}
        selectForBatch={selectForBatch}
        loadPreview={async (nodeId, toDeliveryId) =>
          (await getOrchestrationClient()).workbenchPreview({
            id: detail.id,
            nodeId,
            toDeliveryId,
          })
        }
      />
    );
  }
  function developmentSection(id: string, dependencies: string[]) {
    return (
      <article key={id} aria-label="开发" className={noteSurface}>
        <header className="space-y-2">
          <h3 className="text-sm font-semibold">开发</h3>
          {stepPrerequisites(dependencies)}
        </header>
        {Array.from(groups, ([id, list], groupIndex) => {
          const nodeLanes = dependencyLanes(list, (node) => workflowDependencies(node).keys());
          const cards = nodeLanes.map((lane) => (
            <div key={lane[0].id} className={noteGrid}>
              {lane.map((node) => nodeCard(node, true))}
            </div>
          ));
          if (!id)
            return (
              <MilestoneGroup key="unscoped" title="开发任务">
                {cards}
              </MilestoneGroup>
            );

          const milestone = getMilestone(id, state, artifacts);
          const batch = list.flatMap((node) => {
            if (!detail.availableActions[node.id]?.accept || node.type !== 'ply.repo-task')
              return [];
            const delivery = selectedWorkflowDelivery(state, node.id);
            return delivery && batchSelected.has(delivery.id) ? [decisionItem(delivery)] : [];
          });
          return (
            <MilestoneGroup
              key={'milestone:' + id}
              title={'里程碑 ' + (groupIndex + 1) + ' · ' + (milestone?.title ?? id)}
              milestone={milestone}
            >
              {cards}
              {batch.length > 0 && (
                <div className="space-y-2" aria-label="批量签收">
                  <WorkbenchField title="批量签收备注">
                    <WorkbenchTextarea
                      value={batchNotes[id] ?? ''}
                      onChange={(note) => setBatchNotes((current) => ({ ...current, [id]: note }))}
                    />
                  </WorkbenchField>
                  <ul className="space-y-1 text-xs wrap-anywhere text-foreground-muted">
                    {batch.map(({ nodeId, deliveryId }) => (
                      <li key={deliveryId}>
                        {titleById(nodeId)} · <code>{deliveryId}</code>
                      </li>
                    ))}
                  </ul>
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={pending.has('*') || batch.some(({ nodeId }) => pending.has(nodeId))}
                    onClick={async () => {
                      if (
                        await execute({
                          kind: 'decide',
                          decision: 'accept',
                          items: batch,
                          note: batchNotes[id] ?? '',
                        })
                      ) {
                        setBatchSelected((current) => {
                          const next = new Set(current);
                          for (const { deliveryId } of batch) next.delete(deliveryId);
                          return next;
                        });
                      }
                    }}
                  >
                    批量签收 {batch.length} 个任务版本
                  </Button>
                </div>
              )}
            </MilestoneGroup>
          );
        })}
      </article>
    );
  }

  function stepPrerequisites(dependencies: string[]) {
    if (!dependencies.length) return null;
    return (
      <p className="text-xs wrap-anywhere text-foreground-muted">
        前置：{dependencies.map((id) => stepTitles.get(id) ?? id).join('、')}
      </p>
    );
  }

  return (
    <section aria-label="需求步骤" className="space-y-5">
      <Tabs.Root
        value={selectedTabId}
        onValueChange={(value) => {
          if (typeof value === 'string')
            setTabs((current) => ({
              selected: value,
              visited: new Set([
                ...current.visited,
                ...(selectedTabId ? [selectedTabId, value] : [value]),
              ]),
            }));
        }}
        className="space-y-4"
      >
        <Tabs.List aria-label="需求步骤" activateOnFocus className="max-w-full flex-wrap px-1">
          {stepsWithTitles.map(({ step, title }) => (
            <Tabs.Tab
              key={step.tabId}
              value={step.tabId}
              title={title}
              className="max-w-48 min-w-0"
            >
              <span
                data-current={selectedTabId === step.tabId}
                className="min-w-0 truncate rounded-sm px-2 py-0.5 text-xs text-foreground-muted data-[current=true]:bg-background-secondary-2 data-[current=true]:font-medium data-[current=true]:text-foreground"
              >
                {title}
              </span>
            </Tabs.Tab>
          ))}
        </Tabs.List>
        {stepsWithTitles.map(({ step, title }) => (
          <Tabs.Panel key={step.tabId} value={step.tabId} keepMounted className="group/step-panel">
            {(selectedTabId === step.tabId || tabs.visited.has(step.tabId)) && (
              <div className="rounded-lg group-focus-visible/step-panel:ring-2 group-focus-visible/step-panel:ring-border-primary">
                {step.kind === 'node' ? (
                  nodeCard(step.node, false)
                ) : step.kind === 'development' ? (
                  developmentSection(step.id, step.dependencies)
                ) : (
                  <article aria-label={title} className={noteSurface}>
                    <header className="flex flex-wrap items-baseline justify-between gap-2">
                      <h3 className="text-sm font-semibold wrap-anywhere">{title}</h3>
                      <span className="px-2 py-0.5 text-xs text-foreground-muted">待生成</span>
                    </header>
                    {stepPrerequisites(step.dependencies)}
                    <p className="text-xs text-foreground-muted">{step.pending}</p>
                  </article>
                )}
              </div>
            )}
          </Tabs.Panel>
        ))}
      </Tabs.Root>
      <WorkbenchRollbackStatus
        detail={detail}
        projects={projects}
        titleById={titleById}
        busy={pending.has('*') || pending.size > 0}
        onSubmit={execute}
      />
    </section>
  );
}

function projectName(binding: ProjectBinding) {
  return projectData(getProjectStore(binding.projectId))?.name ?? binding.projectId;
}

export const WorkbenchWorkflow = observer(function WorkbenchWorkflow({
  requirementId,
  renderLegacy,
}: {
  requirementId: string;
  renderLegacy: (projectId: string, requirementId: string) => ReactNode;
}) {
  const queries = useQueryClient();
  const query = useQuery({
    queryKey: detailKey(requirementId),
    queryFn: async () => (await getOrchestrationClient()).workbenchGet({ id: requirementId }),
    retry: false,
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const running = useRef(new Set<string>());
  const [pending, setPending] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    let disposed = false;
    let stop: (() => void) | undefined;
    const refresh = () => {
      if (!disposed)
        void queries.invalidateQueries({ queryKey: detailKey(requirementId), exact: true });
    };
    void getOrchestrationClient()
      .then((client) =>
        client.events.subscribe(allRequirementsEventKey, { onEvent: refresh, onGap: refresh })
      )
      .then((unsubscribe) => {
        if (disposed) unsubscribe();
        else {
          stop = unsubscribe;
          refresh();
        }
      })
      .catch(() => {
        // Manual retry remains available if the event connection fails.
      });
    return () => {
      disposed = true;
      stop?.();
    };
  }, [queries, requirementId]);

  async function run(keys: string[], command: () => Promise<WorkbenchDetail>) {
    if (
      keys.some((key) => running.current.has(key)) ||
      running.current.has('*') ||
      (keys.includes('*') && running.current.size)
    )
      return false;
    for (const key of keys) running.current.add(key);
    setPending(new Set(running.current));
    const errorKey = keys[0] ?? '*';
    setErrors((current) => {
      const next = { ...current };
      for (const key of keys) delete next[key];
      return next;
    });
    try {
      const detail = await command();
      queries.setQueryData<WorkbenchDetail>(detailKey(requirementId), (current) =>
        current && current.revision > detail.revision ? current : detail
      );
      return true;
    } catch (error) {
      setErrors((current) => ({ ...current, [errorKey]: errorText(error) }));
      return false;
    } finally {
      for (const key of keys) running.current.delete(key);
      setPending(new Set(running.current));
      void queries.invalidateQueries({ queryKey: detailKey(requirementId), exact: true });
    }
  }

  const detail = query.data;
  if (!detail) {
    return query.isPending ? (
      <div role="status" className="flex items-center justify-center gap-2 p-6 text-sm">
        <Spinner size="sm" /> 正在读取工作流…
      </div>
    ) : (
      <EmptyState
        bare
        role="alert"
        label="无法读取工作流"
        description={query.error?.message}
        action={
          <Button size="sm" onClick={() => void query.refetch()}>
            重试
          </Button>
        }
      />
    );
  }
  const projects = new Map(
    detail.projects.map((project) => [project.repositoryId, projectName(project)])
  );
  return (
    <div className="min-h-0 min-w-0 flex-1 space-y-7 overflow-y-auto pb-4">
      <RequirementHeader
        detail={detail}
        projects={projects}
        onSave={(values) =>
          run(['*'], async () =>
            (await getOrchestrationClient()).workbenchUpdate({ id: requirementId, ...values })
          )
        }
      />
      {errors['*'] && (
        <p role="alert" className="text-sm break-words">
          {errors['*']}
        </p>
      )}
      {query.error && (
        <p role="status" className="text-sm">
          更新工作流失败，显示上次读取的记录。{' '}
          <Button size="xs" onClick={() => void query.refetch()}>
            重新读取
          </Button>
        </p>
      )}
      {detail.state ? (
        <WorkflowNodes
          detail={{ ...detail, state: detail.state }}
          projects={projects}
          pending={pending}
          errors={errors}
          execute={(action) =>
            run(
              'nodeId' in action
                ? [action.nodeId]
                : action.kind === 'decide'
                  ? action.items.map(({ nodeId }) => nodeId)
                  : ['*'],
              async () =>
                (await getOrchestrationClient()).workbenchAct({ id: requirementId, action })
            )
          }
        />
      ) : (
        detail.mode === 'legacy' &&
        detail.projects[0] && (
          <div className="space-y-2">
            <p className="text-xs text-foreground-muted">
              兼容旧工作流：保留原角色、会话和交付历史；旧完成记录不等同于签收。
            </p>
            {renderLegacy(detail.projects[0].projectId, detail.id)}
          </div>
        )
      )}
    </div>
  );
});
