import { EmptyState } from '@ply/ui/react/components';
import { Button, Checkbox, Spinner, Tabs } from '@ply/ui/react/primitives';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { observer } from 'mobx-react-lite';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import {
  getProjectStore,
  projectData,
} from '@core/features/projects/api/browser/stores/project-selectors';
import { getHostClient } from '@core/primitives/desktop-host/browser/host-client';
import { getOrchestrationClient } from '../api/client';
import { allRequirementsEventKey } from '../api/contract';
import type { TemplateNode } from '../api/plugins/graph';
import { refSchema, type Json, type Ref } from '../api/plugins/protocol';
import {
  candidateSetSchema,
  developmentPlanSchema,
  REQUIREMENT_ANALYSIS_FORM_KIND,
  requirementAnalysisCheckpointSchema,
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
import { REQUIREMENT_ANALYSIS_VERSION } from '../plugins/builtin/requirements/manifest';
import {
  downloadWorkbenchReport,
  workbenchArtifactMarkdown,
  WorkbenchDeliveryEvidence,
  WorkbenchEvidence,
  WorkbenchRef,
  workbenchDate,
  type ArtifactIndex,
  type WorkbenchDocumentNavigation,
  type WorkbenchDocumentTarget,
} from './workbench-evidence';
import { WorkbenchForm } from './workbench-form';
import { WorkbenchAttemptHistory } from './workbench-history';
import { WorkbenchField, WorkbenchTextarea } from './workbench-plan-editor';
import {
  WorkbenchRequirementAnalysis,
  WorkbenchRequirementDraft,
} from './workbench-requirement-analysis';
import { WorkbenchRequirementHeader } from './workbench-requirement-header';
import { WorkbenchRollbackStatus } from './workbench-rollback-status';
import {
  dependencyLanes,
  layoutWorkbenchSteps,
  workflowDependencies,
} from './workbench-step-layout';

type Decide = Extract<WorkbenchAction, { kind: 'decide' }>;
type DecisionItems = Decide['items'];
type Invoke = (
  action: WorkbenchAction,
  followUp?: 'retry-requirement-analysis'
) => Promise<boolean>;
type DetailWithWorkflow = WorkbenchDetail & { state: WorkflowState };
type ProjectBinding = WorkbenchDetail['projects'][number];

const detailKey = (id: string) => ['orchestration-workflow', id] as const;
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

const isRequirementAnalysisNode = (node: TemplateNode) =>
  node.type === 'ply.requirements' && node.version === REQUIREMENT_ANALYSIS_VERSION;

const decisionItem = (delivery: WorkflowDelivery): DecisionItems[number] => ({
  nodeId: delivery.nodeId,
  deliveryId: delivery.id,
  ...(delivery.candidate ? { candidate: delivery.candidate } : {}),
});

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

function NodeCard({
  node,
  detail,
  busy,
  commandError,
  execute,
  artifacts,
  documents,
  requestedDocumentId,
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
  artifacts: ArtifactIndex;
  documents: WorkbenchDocumentNavigation;
  requestedDocumentId?: string;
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
  const checkpointValue = waiting && artifacts.get(refKey(waiting.checkpoint))?.value;
  const checkpoint =
    checkpointValue && typeof checkpointValue === 'object' && !Array.isArray(checkpointValue)
      ? checkpointValue
      : undefined;
  const suggestion = checkpoint?.suggestion;
  const draft = suggestion ?? (previous && artifacts.get(refKey(previous))?.value);
  const isRequirementAnalysis = isRequirementAnalysisNode(node);
  const analysisForm =
    isRequirementAnalysis &&
    request?.kind === 'form' &&
    request.schema.kind === REQUIREMENT_ANALYSIS_FORM_KIND &&
    request.schema.schemaVersion === 1;
  const analysis = isRequirementAnalysis
    ? requirementAnalysisCheckpointSchema.safeParse(checkpoint).data
    : undefined;
  const analysisDraft = analysis?.suggestion?.markdown;
  // Do not list analysis history, but preserve exact upstream document links from other stages.
  const shownDeliveries = isRequirementAnalysis
    ? deliveries.filter(
        (delivery) =>
          delivery.id === selected?.id ||
          (requestedDocumentId &&
            Object.values(delivery.outputs)
              .flat()
              .some((ref) => documents.anchorId(delivery.id, ref) === requestedDocumentId))
      )
    : deliveries;
  const analysisInFlight =
    isRequirementAnalysis &&
    (attempt?.status === 'running' ||
      attempt?.status === 'waiting' ||
      attempt?.status === 'paused' ||
      attempt?.status === 'cancelling');
  const showRevision = !isRequirementAnalysis && !!actions?.revise;
  const retryAnalysis =
    isRequirementAnalysis &&
    !selected &&
    actions?.pluginEnabled !== false &&
    ((actions?.revise && ['failed', 'cancelled'].includes(attempt?.status ?? '')) ||
      attempt?.status === 'paused');
  const showDecision =
    !!selected &&
    (isRequirementAnalysis
      ? !!actions?.accept && !analysisInFlight
      : !!(actions?.accept || actions?.return));
  const actual =
    node.type === 'ply.archive' && request?.kind === 'form'
      ? refSchema.safeParse(checkpoint?.actual).data
      : undefined;
  const simpleTestCandidate =
    state.template.workflow === 'simple' &&
    node.type === 'ply.manual-acceptance' &&
    request?.kind === 'form'
      ? refSchema.safeParse(checkpoint?.candidate).data
      : undefined;
  const signed = attempt?.inputs.bundle?.[0] ?? simpleTestCandidate;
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
  const analysisStatus = analysisForm
    ? analysis?.clarificationQuestions?.length
      ? '待澄清'
      : analysisDraft
        ? '待核对草稿'
        : '待补充材料'
    : isRequirementAnalysis && actions?.accept && showDecision
      ? '待验收'
      : undefined;
  const status = canExport
    ? '归档完成'
    : node.type === 'ply.archive' && selected && !attempt && actions?.start
      ? '待重新核对'
      : (analysisStatus ?? nodeStatus(state, node.id, !!actions?.start));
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
            {isRequirementAnalysis && status === '已签收' ? '已验收' : status}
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
          {analysisForm &&
          analysis?.draftError &&
          !analysis.suggestion &&
          !analysis.clarificationQuestions?.length
            ? '需求草稿生成失败'
            : waiting.reason}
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
                {artifact && (
                  <WorkbenchEvidence
                    value={artifact.value}
                    projectNames={projects}
                    artifactRef={ref}
                  />
                )}
              </div>
            );
          })}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2 empty:hidden">
        {actions?.start && !(isRequirementAnalysis && selected) && (
          <Button
            size="sm"
            variant="primary"
            disabled={busy}
            onClick={() => void execute({ kind: 'start', nodeId: node.id })}
          >
            {node.type === 'ply.archive'
              ? '核对交付并归档'
              : isRequirementAnalysis
                ? '生成需求文档'
                : '开始'}
          </Button>
        )}
        {retryAnalysis && (
          <Button
            size="sm"
            disabled={busy}
            onClick={() =>
              void (attempt?.status === 'paused'
                ? execute({ kind: 'recover' })
                : execute(
                    { kind: 'revise', nodeId: node.id, reason: '重试首次需求分析' },
                    'retry-requirement-analysis'
                  ))
            }
          >
            重试
          </Button>
        )}
        {!isRequirementAnalysis && task && (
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
        {!isRequirementAnalysis && actions?.cancel && attempt && (
          <Button
            size="sm"
            disabled={busy}
            onClick={() => void execute({ kind: 'cancel', nodeId: node.id, attemptId: attempt.id })}
          >
            停止本轮
          </Button>
        )}
        {!isRequirementAnalysis &&
          attempt?.status === 'paused' &&
          actions?.pluginEnabled !== false && (
            <Button size="sm" disabled={busy} onClick={() => void execute({ kind: 'recover' })}>
              核对后台执行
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
      {isRequirementAnalysis && detail.requirementDocumentSaveError && (
        <div role="alert" className="space-y-2 text-sm wrap-anywhere">
          <p>需求文档保存失败：{detail.requirementDocumentSaveError}</p>
          <Button size="sm" disabled={busy} onClick={() => void execute({ kind: 'recover' })}>
            重试保存
          </Button>
        </div>
      )}
      {analysisDraft && !(analysisForm && actions?.resume) && (
        <WorkbenchRequirementDraft
          markdown={analysisDraft}
          sourceMaterial={analysis?.sourceMaterialDraft}
        />
      )}
      {actions?.resume &&
        request?.kind === 'form' &&
        attempt &&
        (analysisForm ? (
          <WorkbenchRequirementAnalysis
            key={attempt.id + '/' + request.id}
            busy={busy}
            analysis={analysis}
            onSubmit={submit}
          />
        ) : (
          <WorkbenchForm
            key={attempt.id + '/' + request.id}
            schema={request.schema}
            busy={busy}
            title={detail.title}
            projects={formProjects}
            scenarios={scenarios}
            draft={draft}
            documentInstructions={
              typeof checkpoint?.documentInstructions === 'string'
                ? checkpoint.documentInstructions
                : undefined
            }
            onSubmit={submit}
          />
        ))}
      {!isRequirementAnalysis && review && (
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
      {shownDeliveries.map((delivery) => (
        <WorkbenchDeliveryEvidence
          key={delivery.id}
          delivery={delivery}
          decisions={state.decisions.filter((decision) => decision.deliveryId === delivery.id)}
          selected={delivery.id === selected?.id}
          artifacts={artifacts}
          projectNames={projects}
          documents={documents}
        />
      ))}
      {selected && actions && showDecision && (
        <div className="space-y-2">
          {!isRequirementAnalysis && (
            <WorkbenchField title={actions.accept ? '签收备注（退回时必填）' : '退回原因'}>
              <WorkbenchTextarea value={note} onChange={setNote} />
            </WorkbenchField>
          )}
          <div className="flex flex-wrap items-center gap-2">
            {actions.accept && (
              <Button
                size="sm"
                variant="primary"
                disabled={busy}
                onClick={() => void decide('accept')}
              >
                {isRequirementAnalysis
                  ? '验收通过'
                  : node.type === 'ply.development-plan'
                    ? '批准此版计划'
                    : '签收此版'}
              </Button>
            )}
            {!isRequirementAnalysis && actions.return && (
              <Button
                size="sm"
                disabled={busy || !note.trim()}
                onClick={() => void decide('return')}
              >
                退回此版
              </Button>
            )}
            {state.template.workflow !== 'simple' &&
              node.type === 'ply.repo-task' &&
              actions.accept && (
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
      {!isRequirementAnalysis && actions && (showRevision || actions.reuse) && (
        <div className="space-y-2">
          <WorkbenchField title={review ? '复核意见' : '修订原因'}>
            <WorkbenchTextarea value={reason} onChange={setReason} maxLength={8000} />
          </WorkbenchField>
          <div className="flex flex-wrap gap-2">
            {showRevision && (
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
      {!isRequirementAnalysis &&
        state.revisions
          .filter((revision) => revision.nodeId === node.id)
          .map((revision, index) => (
            <p key={index} className="text-sm text-foreground-muted">
              {revision.kind === 'rollback' ? '回退' : '修订'} · {workbenchDate(revision.createdAt)}{' '}
              · {revision.reason}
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
  const { lanes, development } = layoutWorkbenchSteps(nodes, state.template.workflow);
  const steps = lanes.flat();
  const stepsWithTitles = steps.map((step) => ({
    step,
    title:
      step.kind === 'node'
        ? state.template.workflow === 'simple' && step.node.type === 'ply.manual-acceptance'
          ? '测试'
          : titleById(step.id)
        : step.title,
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
  const showingRequirementAnalysis = steps.some(
    (step) =>
      step.tabId === selectedTabId && step.kind === 'node' && isRequirementAnalysisNode(step.node)
  );
  const documentScope = useId();
  const [pendingDocument, setPendingDocument] = useState<WorkbenchDocumentTarget>();
  const documentTabs = new Map(
    steps.flatMap((step) => (step.kind === 'node' ? [[step.id, step.tabId]] : []))
  );
  const documentTargets = new Map<string, WorkbenchDocumentTarget>();
  const documentAnchorId = (deliveryId: string, ref: Ref) =>
    `${documentScope}-${encodeURIComponent(JSON.stringify([deliveryId, refKey(ref)]))}`;
  for (const delivery of state.deliveries) {
    const tabId = documentTabs.get(delivery.nodeId);
    if (!tabId) continue;
    for (const ref of Object.values(delivery.outputs).flat()) {
      const key = refKey(ref);
      if (!documentTargets.has(key) && workbenchArtifactMarkdown(ref, artifacts.get(key)?.value)) {
        documentTargets.set(key, { id: documentAnchorId(delivery.id, ref), tabId });
      }
    }
  }
  function selectTab(tabId: string) {
    setTabs((current) => ({
      selected: tabId,
      visited: new Set([...current.visited, ...(selectedTabId ? [selectedTabId, tabId] : [tabId])]),
    }));
  }
  const documents: WorkbenchDocumentNavigation = {
    anchorId: documentAnchorId,
    target: (ref) => documentTargets.get(refKey(ref)),
    open: (target) => {
      selectTab(target.tabId);
      setPendingDocument({ ...target });
    },
  };
  useEffect(() => {
    if (!pendingDocument) return;
    const frame = requestAnimationFrame(() => {
      const target = document.getElementById(pendingDocument.id);
      target?.scrollIntoView({ block: 'nearest' });
      target?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [pendingDocument]);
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
        documents={documents}
        requestedDocumentId={pendingDocument?.id}
        projects={projects}
        titleById={titleById}
        selectedForBatch={!!selected && batchSelected.has(selected.id)}
        selectForBatch={selectForBatch}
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
    <section
      aria-label={state.template.workflow === 'simple' ? '流程步骤' : '需求步骤'}
      className="space-y-5"
    >
      <Tabs.Root
        value={selectedTabId}
        onValueChange={(value) => {
          if (typeof value === 'string') selectTab(value);
        }}
        className="space-y-4"
      >
        <Tabs.List
          aria-label={state.template.workflow === 'simple' ? '流程步骤' : '需求步骤'}
          activateOnFocus
          className="max-w-full flex-wrap px-1"
        >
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
      {!showingRequirementAnalysis && (
        <WorkbenchRollbackStatus
          detail={detail}
          projects={projects}
          titleById={titleById}
          busy={pending.has('*') || pending.size > 0}
          onSubmit={execute}
        />
      )}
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

  function updateDetailCache(detail: WorkbenchDetail) {
    queries.setQueryData<WorkbenchDetail>(detailKey(requirementId), (current) =>
      current && current.revision > detail.revision ? current : detail
    );
  }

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
      updateDetailCache(await command());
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
      <WorkbenchRequirementHeader
        key={detail.id}
        detail={detail}
        projects={projects}
        onSave={(field, value, previous) =>
          run(['*'], async () => {
            const latest = queries.getQueryData<WorkbenchDetail>(detailKey(requirementId));
            if (!latest || latest[field] !== previous) {
              throw new Error('此字段已有更新，请核对当前内容后重试。');
            }
            return (await getOrchestrationClient()).workbenchUpdate({
              id: requirementId,
              title: latest.title,
              goal: latest.goal,
              revision: latest.revision,
              [field]: value,
            });
          })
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
          execute={(action, followUp) =>
            run(
              'nodeId' in action
                ? [action.nodeId]
                : action.kind === 'decide'
                  ? action.items.map(({ nodeId }) => nodeId)
                  : ['*'],
              async () => {
                const api = await getOrchestrationClient();
                const latest = await api.workbenchAct({ id: requirementId, action });
                if (followUp === 'retry-requirement-analysis' && action.kind === 'revise') {
                  // Keep the reset visible if dispatch fails so the owner can retry the start.
                  updateDetailCache(latest);
                  return api.workbenchAct({
                    id: requirementId,
                    action: { kind: 'start', nodeId: action.nodeId },
                  });
                }
                return latest;
              }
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
