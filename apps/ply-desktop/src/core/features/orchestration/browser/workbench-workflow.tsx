import { EmptyState } from '@ply/ui/react/components';
import { Button, Checkbox, Spinner, Tabs } from '@ply/ui/react/primitives';
import { replaceEqualDeep, useQuery, useQueryClient } from '@tanstack/react-query';
import { observer } from 'mobx-react-lite';
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import {
  getProjectStore,
  projectData,
} from '@core/features/projects/api/browser/stores/project-selectors';
import { getHostClient } from '@core/primitives/desktop-host/browser/host-client';
import { getOrchestrationClient } from '../api/client';
import { allRequirementsEventKey } from '../api/contract';
import { getDocumentWorkflow } from '../api/plugins/document-workflow';
import type { TemplateNode } from '../api/plugins/graph';
import { refSchema, type Json, type Ref } from '../api/plugins/protocol';
import {
  authoringResultSchema,
  candidateSetSchema,
  developmentPlanSchema,
  REQUIREMENT_ANALYSIS_FINISHED,
  REQUIREMENT_ANALYSIS_INTERRUPTED,
  requirementAnalysisCheckpointSchema,
  taskConfigSchema,
  testPlanSchema,
  type DevelopmentPlan,
  type RequirementAnalysisCheckpoint,
} from '../api/plugins/schemas';
import type { WorkbenchAction, WorkbenchDetail } from '../api/workbench-contract';
import {
  activeWorkflowAttempt,
  currentWorkflowArchive,
  refKey,
  resolveWorkflowInputs,
  selectedWorkflowDelivery,
  type WorkflowAttempt,
  type WorkflowDelivery,
  type WorkflowState,
} from '../api/workflow-state';
import { useRequirementAnalysisProgress } from './use-requirement-analysis-progress';
import type {
  RequirementDraftSave,
  RequirementDraftSaveAck,
} from './use-requirement-draft-autosave';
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
import { WorkbenchExecutionErrorDialog } from './workbench-execution-error-dialog';
import { WorkbenchFlowDiagram, type WorkflowDiagramNode } from './workbench-flow-diagram';
import { WorkbenchForm } from './workbench-form';
import { WorkbenchAttemptHistory } from './workbench-history';
import { WorkbenchField, WorkbenchTextarea } from './workbench-plan-editor';
import { WorkbenchRequirementAcceptanceResult } from './workbench-requirement-acceptance-result';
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
  followUp?: 'restart-document-authoring' | 'autosave-requirement-draft'
) => Promise<boolean>;
type DetailWithWorkflow = WorkbenchDetail & { state: WorkflowState };
type ProjectBinding = WorkbenchDetail['projects'][number];
type AnalysisFailure = { id: string; message: string; code?: string; savingDraft?: boolean };
type CommandError = AnalysisFailure & { requirementId: string };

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

type StepStatus = Pick<WorkflowDiagramNode, 'status' | 'tone' | 'disabled'>;

function diagramNodeStatus(
  node: TemplateNode,
  detail: DetailWithWorkflow,
  artifacts: ArtifactIndex,
  previouslyReached: ReadonlySet<string>,
  archivedNodeId: string | undefined
): StepStatus {
  const { state } = detail;
  const actions = detail.availableActions[node.id];
  const canStart = !!actions?.start;
  // Being allowed to execute a plugin and having reached its stage are separate.
  // A disabled plugin can still be inspected when its inputs are ready.
  const disabledPluginReady =
    actions?.pluginEnabled === false && resolveWorkflowInputs(state, node) !== null;
  if (!canStart && !previouslyReached.has(node.id) && !disabledPluginReady) {
    return { status: '未到达', tone: 'neutral', disabled: true };
  }

  const view = (status: string, tone: StepStatus['tone']): StepStatus => ({
    status,
    tone,
    disabled: false,
  });
  if (node.id === archivedNodeId) return view('归档完成', 'success');
  const attempt = activeWorkflowAttempt(state, node.id);
  if (
    node.type === 'ply.archive' &&
    !attempt &&
    canStart &&
    selectedWorkflowDelivery(state, node.id)
  )
    return view('待重新核对', 'warning');
  const analysis = getDocumentWorkflow(node);
  const quality = !!analysis?.qualityKind;
  if (quality && !attempt && canStart)
    return view(analysis?.documentKind === 'technical.doc' ? '待设计' : '待分析', 'active');
  if (quality && attempt?.status === 'running') return view('处理中', 'active');
  if (analysis && attempt?.status === 'waiting' && attempt.waiting) {
    const checkpoint = requirementAnalysisCheckpointSchema.safeParse(
      artifacts.get(refKey(attempt.waiting.checkpoint))?.value
    ).data;
    if (quality && checkpoint?.qualityReviewPending) return view('验收中', 'active');
    if (attempt.waiting.request.kind === 'form') {
      if (checkpointFailure(attempt, checkpoint)) return view('草稿生成失败', 'error');
      if (quality && checkpoint?.qualityError) return view('验收失败', 'error');
      if (quality && checkpoint?.qualityReview) {
        return checkpoint.qualityReview.result.checks.every((check) => check.passed)
          ? view('待签收', 'active')
          : view('待完善', 'warning');
      }
      if (quality && checkpoint?.clarificationQuestions?.length) return view('待澄清', 'active');
      if (quality && checkpoint?.suggestion) return view('已输出', 'active');
    } else if (quality) {
      return view(checkpoint?.suggestion ? '澄清中' : '分析中', 'active');
    }
  }
  const status = nodeStatus(state, node.id, canStart);
  switch (status) {
    case '已签收':
      return view(analysis && !quality ? '已验收' : status, 'success');
    case '交付已验证':
      return actions?.accept
        ? view(analysis && !quality ? '待验收' : '待签收', 'active')
        : view(status, 'success');
    case '执行失败':
      return view(status, 'error');
    case '待复核':
    case '暂停待核对':
    case '本轮已停止':
    case '已退回':
    case '需要返工':
      return view(status, 'warning');
    case '待前置交付':
      return disabledPluginReady ? view('插件已禁用', 'warning') : view(status, 'neutral');
    default:
      return view(status, 'active');
  }
}

function developmentStatus(nodes: readonly StepStatus[]): StepStatus {
  const first = nodes[0];
  if (!first) return { status: '待生成', tone: 'neutral', disabled: true };
  if (nodes.length === 1) return first;
  if (nodes.every((node) => node.tone === 'success')) {
    return { status: '已完成', tone: 'success', disabled: false };
  }
  for (const tone of ['error', 'warning', 'active'] as const) {
    const matching = nodes.find((node) => node.tone === tone);
    if (matching) return matching;
  }
  return nodes.some((node) => !node.disabled)
    ? { status: '待前置交付', tone: 'neutral', disabled: false }
    : first;
}

function checkpointFailure(
  attempt: WorkflowAttempt | undefined,
  analysis: RequirementAnalysisCheckpoint | undefined
): AnalysisFailure | undefined {
  if (!attempt || !analysis?.draftError) return;
  const { draftFailure, draftError } = analysis;
  if (draftFailure) return { ...draftFailure, message: draftError };
  // Older checkpoints did not identify execution errors separately. Match only a
  // recorded runner failure, not local validation guidance or an intentional stop.
  const event = [...attempt.consumedEvents].reverse().find((item) => item.kind === 'job');
  const result = authoringResultSchema.safeParse(event?.value).data;
  if (
    event &&
    result?.kind === 'runner-error' &&
    result.message === draftError &&
    result.code !== REQUIREMENT_ANALYSIS_INTERRUPTED &&
    result.code !== REQUIREMENT_ANALYSIS_FINISHED
  )
    return { id: event.id, code: result.code, message: draftError };
}

function NodeCard({
  node,
  detail,
  busy,
  activePanel,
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
  controlsHost,
  onQualitySigned,
}: {
  node: TemplateNode;
  detail: DetailWithWorkflow;
  busy: boolean;
  activePanel: boolean;
  commandError?: CommandError;
  execute: Invoke;
  artifacts: ArtifactIndex;
  documents: WorkbenchDocumentNavigation;
  requestedDocumentId?: string;
  projects: ReadonlyMap<string, string>;
  titleById: (id: string) => string;
  selectedForBatch: boolean;
  selectForBatch: (deliveryId: string, value: boolean) => void;
  nested: boolean;
  controlsHost: HTMLDivElement | null;
  onQualitySigned: () => void;
}) {
  const queries = useQueryClient();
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
  const [dismissedFailures, setDismissedFailures] = useState<ReadonlySet<string>>(() => new Set());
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
  const draftSaveEvent = useRef<{ requestId: string; value: string; criteria: string } | undefined>(
    undefined
  );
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
  const documentWorkflow = getDocumentWorkflow(node);
  const interactiveDocument = !!documentWorkflow;
  const qualityDocument = !!documentWorkflow?.qualityKind;
  const technicalDocument = documentWorkflow?.documentKind === 'technical.doc';
  const documentLabel = documentWorkflow?.documentLabel ?? '需求文档';
  const terminalAnalysis = interactiveDocument && attempt?.status === 'failed';
  const checkpointValue = waiting
    ? artifacts.get(refKey(waiting.checkpoint))?.value
    : terminalAnalysis
      ? [...state.artifacts]
          .reverse()
          .find(
            (entry) => entry.attemptId === attempt.id && entry.ref.kind === 'workbench.checkpoint'
          )?.value
      : undefined;
  const checkpoint =
    checkpointValue && typeof checkpointValue === 'object' && !Array.isArray(checkpointValue)
      ? checkpointValue
      : undefined;
  const suggestion = checkpoint?.suggestion;
  const draft = suggestion ?? (previous && artifacts.get(refKey(previous))?.value);
  const analysisForm =
    interactiveDocument &&
    request?.kind === 'form' &&
    request.schema.kind === documentWorkflow.formKind &&
    request.schema.schemaVersion === 1;
  const analysis = interactiveDocument
    ? requirementAnalysisCheckpointSchema.safeParse(checkpoint).data
    : undefined;
  const analysisDraft = analysis?.suggestion?.markdown;
  const draftFailure = interactiveDocument ? checkpointFailure(attempt, analysis) : undefined;
  const jobFailure =
    terminalAnalysis && attempt.failure
      ? { id: 'attempt:' + attempt.id, ...attempt.failure }
      : draftFailure && { ...draftFailure, id: 'job:' + attempt?.id + '/' + draftFailure.id };
  const diskSaveError = technicalDocument
    ? detail.technicalDocumentSaveError
    : detail.requirementDocumentSaveError;
  const diskFailure = diskSaveError
    ? {
        id: 'document:' + diskSaveError,
        message: documentLabel + '保存失败：' + diskSaveError,
      }
    : undefined;
  const activeFailure =
    interactiveDocument && activePanel
      ? [commandError, diskFailure, jobFailure].find(
          (item) => item && !dismissedFailures.has(item.id)
        )
      : undefined;
  const analysisJob = interactiveDocument && request?.kind === 'job' ? request : undefined;
  const pendingFormValue =
    attempt?.pendingEvent?.kind === 'form' ? attempt.pendingEvent.value : undefined;
  const pendingFormKind =
    pendingFormValue !== null &&
    typeof pendingFormValue === 'object' &&
    !Array.isArray(pendingFormValue)
      ? pendingFormValue.kind
      : undefined;
  const analysisSaving =
    analysisForm && attempt?.status === 'running' && pendingFormKind === 'save';
  const pendingStop =
    analysisJob &&
    attempt?.pendingEvent?.kind === 'job' &&
    attempt.pendingEvent.id === analysisJob.id
      ? authoringResultSchema.safeParse(attempt.pendingEvent.value).data
      : undefined;
  const analysisStopping =
    !!analysisJob &&
    (attempt?.status === 'cancelling' ||
      (pendingStop?.kind === 'runner-error' &&
        (pendingStop.code === REQUIREMENT_ANALYSIS_INTERRUPTED ||
          pendingStop.code === REQUIREMENT_ANALYSIS_FINISHED)));
  const analysisRunning =
    interactiveDocument &&
    !analysisStopping &&
    ((attempt?.status === 'running' && !analysisSaving) ||
      (!!analysisJob && attempt?.status === 'waiting'));
  const qualityReviewRunning =
    qualityDocument &&
    (analysisRunning || analysisStopping) &&
    (analysis?.qualityReviewPending === true || pendingFormKind === 'review-quality');
  const liveProgress = useRequirementAnalysisProgress(
    detail.id,
    analysisJob && (analysisRunning || analysisStopping) ? attempt?.id : undefined,
    analysisRunning || analysisStopping ? analysisJob?.id : undefined,
    detail.requirementAnalysisProgress,
    documentLabel
  );
  const analysisEditable =
    analysisForm && (!!actions?.resume || analysisSaving) && detail.status !== 'archived';
  const analysisBusy = analysisRunning || analysisStopping;
  const lastAnalysisJob =
    interactiveDocument && !analysisBusy && attempt
      ? authoringResultSchema.safeParse(
          [...attempt.consumedEvents].reverse().find((event) => event.kind === 'job')?.value
        ).data
      : undefined;
  const qualityReviewStatus =
    liveProgress?.phase === 'validating' ? '正在校验验收结果…' : 'Agent 验收中…';
  let analysisActivity: string | undefined;
  if (analysisStopping) analysisActivity = '正在停止本轮分析…';
  else if (qualityReviewRunning) analysisActivity = qualityReviewStatus;
  else if (analysisRunning)
    analysisActivity = liveProgress?.activity ?? `正在生成${documentLabel}…`;
  else if (interactiveDocument) {
    if (attempt?.status === 'cancelled') analysisActivity = '本轮分析已停止。';
    else if (attempt?.status === 'paused') analysisActivity = '本轮分析已暂停，等待核对。';
    else if (lastAnalysisJob?.kind === 'runner-error') {
      if (
        lastAnalysisJob.code === REQUIREMENT_ANALYSIS_INTERRUPTED &&
        lastAnalysisJob.message === analysis?.draftError
      ) {
        analysisActivity = lastAnalysisJob.message;
      } else if (
        lastAnalysisJob.code === REQUIREMENT_ANALYSIS_FINISHED &&
        analysis?.clarificationEnded
      ) {
        analysisActivity = '本轮澄清已结束。';
      }
    }
  }

  function controlAnalysis(kind: 'interrupt-requirement-analysis' | 'finish-requirement-analysis') {
    if (busy || !analysisRunning || !attempt || !analysisJob) return;
    void execute({ kind, nodeId: node.id, attemptId: attempt.id, requestId: analysisJob.id });
  }

  const analysisInFlight =
    interactiveDocument &&
    (attempt?.status === 'running' ||
      attempt?.status === 'waiting' ||
      attempt?.status === 'paused' ||
      attempt?.status === 'cancelling');
  const retryAnalysis =
    interactiveDocument &&
    (!selected || technicalDocument) &&
    actions?.pluginEnabled !== false &&
    ((actions?.revise && ['failed', 'cancelled'].includes(attempt?.status ?? '')) ||
      attempt?.status === 'paused');
  const showRevision =
    !!actions?.revise &&
    (!interactiveDocument ||
      (technicalDocument &&
        actions.pluginEnabled !== false &&
        !actions.start &&
        !analysisInFlight &&
        !retryAnalysis &&
        !!(review || selected)));
  const showDecision =
    !!selected &&
    (interactiveDocument
      ? !!actions?.accept && !analysisInFlight
      : !!(actions?.accept || actions?.return));
  const canStartAnalysis =
    interactiveDocument && !!actions?.start && (!selected || technicalDocument);
  const showAnalysisEditor =
    canStartAnalysis ||
    retryAnalysis ||
    analysisBusy ||
    !!analysisActivity ||
    analysisEditable ||
    (terminalAnalysis && (!selected || !!analysisDraft));
  // Do not show the previous delivery beneath an active draft or treat its review as
  // current. Explicit links from downstream stages can still open an exact version.
  const shownDeliveries = interactiveDocument
    ? deliveries.filter(
        (delivery) =>
          (delivery.id === selected?.id && (!qualityDocument || !showAnalysisEditor)) ||
          (requestedDocumentId &&
            Object.values(delivery.outputs)
              .flat()
              .some((ref) => documents.anchorId(delivery.id, ref) === requestedDocumentId))
      )
    : deliveries;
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

  async function submit(value: Json, expectedRequestId?: string, quiet = false) {
    if (!attempt || (!expectedRequestId && request?.kind !== 'form')) return false;
    const requestId = expectedRequestId ?? request?.id;
    if (!requestId) return false;
    const key = attempt.id + '/' + requestId;
    const data = JSON.stringify(value);
    if (
      !formEvent.current ||
      formEvent.current.request !== key ||
      formEvent.current.value !== data
    ) {
      formEvent.current = { request: key, value: data, id: crypto.randomUUID() };
    }
    return execute(
      {
        kind: 'resume',
        nodeId: node.id,
        attemptId: attempt.id,
        requestId,
        eventId: formEvent.current.id,
        value,
      },
      quiet ? 'autosave-requirement-draft' : undefined
    );
  }

  function cachedAnalysisForm() {
    const latest = queries.getQueryData<WorkbenchDetail>(detailKey(detail.id));
    const current = latest?.state && activeWorkflowAttempt(latest.state, node.id);
    if (!current || current.id !== attempt?.id || current.waiting?.request.kind !== 'form') return;
    const { request, checkpoint } = current.waiting;
    const artifact = latest.state?.artifacts.find(
      (item) => refKey(item.ref) === refKey(checkpoint)
    );
    const checkpointValue = requirementAnalysisCheckpointSchema.safeParse(artifact?.value).data;
    if (!checkpointValue?.suggestion) return;
    return { requestId: request.id, suggestion: checkpointValue.suggestion };
  }

  async function saveDraft(
    value: RequirementDraftSave,
    expectedRequestId: string
  ): Promise<RequirementDraftSaveAck | undefined> {
    const before = cachedAnalysisForm();
    if (!before) return;
    const encoded = JSON.stringify(value);
    const exactReplay =
      draftSaveEvent.current?.requestId === expectedRequestId &&
      draftSaveEvent.current.value === encoded &&
      formEvent.current?.request === attempt?.id + '/' + expectedRequestId &&
      formEvent.current.value === encoded;
    if (before.requestId !== expectedRequestId && !exactReplay) return;
    const storedCriteria = (suggestion: NonNullable<RequirementAnalysisCheckpoint['suggestion']>) =>
      'successCriteria' in suggestion ? suggestion.successCriteria : [];
    const criteria =
      exactReplay && draftSaveEvent.current
        ? draftSaveEvent.current.criteria
        : (value.successCriteria ?? storedCriteria(before.suggestion)).join('\n');
    draftSaveEvent.current = { requestId: expectedRequestId, value: encoded, criteria };
    if (!(await submit(value, expectedRequestId, true))) return;
    const after = cachedAnalysisForm();
    if (
      !after ||
      after.requestId === expectedRequestId ||
      after.suggestion.markdown !== value.markdown ||
      storedCriteria(after.suggestion).join('\n') !== criteria
    )
      return;
    return { requestId: after.requestId, markdown: value.markdown, criteria };
  }

  async function decide(decision: Decide['decision']) {
    if (!selected) return;
    if (await execute({ kind: 'decide', decision, items: [decisionItem(selected)], note })) {
      setNote('');
    }
  }

  async function submitAnalysis(value: Json, requestId?: string) {
    const submitted = await submit(value, requestId);
    if (
      submitted &&
      value !== null &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      value.kind === 'sign-quality'
    ) {
      onQualitySigned();
    }
    return submitted;
  }

  const title = titleById(node.id);
  const dependencies = workflowDependencies(node);
  const analysisStatus =
    interactiveDocument && actions?.accept && showDecision
      ? qualityDocument
        ? '待签收'
        : '待验收'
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
      className={
        interactiveDocument
          ? 'min-w-0 space-y-3'
          : nested
            ? 'min-w-0 space-y-3 rounded-md bg-background p-3'
            : noteSurface
      }
    >
      {!interactiveDocument && (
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
      )}
      {interactiveDocument &&
        !qualityDocument &&
        (status === '待验收' || status === '待签收' || status === '已签收') && (
          <p className="text-xs text-foreground-muted">
            {status === '已签收' && !qualityDocument ? '已验收' : status}
          </p>
        )}
      {actions?.pluginEnabled === false && (
        <p className="text-sm text-foreground-muted">
          此插件已禁用。要执行此节点，请在设置中启用「{detail.nodeTitles[node.id] ?? node.type}」。
        </p>
      )}
      {!interactiveDocument && commandError && (
        <p role="alert" className="text-sm break-words">
          {commandError.message}
        </p>
      )}
      {activeFailure && (
        <WorkbenchExecutionErrorDialog
          key={activeFailure.id}
          failure={activeFailure}
          savingDraft={'savingDraft' in activeFailure && activeFailure.savingDraft === true}
          retryDocument={
            activeFailure === diskFailure
              ? {
                  run: () => void execute({ kind: 'recover' }),
                  busy,
                  ...(technicalDocument && { hint: '请检查文档保存目录是否可写，再重试。' }),
                }
              : undefined
          }
          dismiss={() => setDismissedFailures((seen) => new Set([...seen, activeFailure.id]))}
        />
      )}
      {!interactiveDocument && waiting && (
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
      {!interactiveDocument && attempt?.failure && (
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
        {actions?.start && !interactiveDocument && (
          <Button
            size="sm"
            variant="primary"
            disabled={busy}
            onClick={() => void execute({ kind: 'start', nodeId: node.id })}
          >
            {node.type === 'ply.archive' ? '核对交付并归档' : '开始'}
          </Button>
        )}
        {!interactiveDocument && task && (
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
        {!interactiveDocument && actions?.cancel && attempt && (
          <Button
            size="sm"
            disabled={busy}
            onClick={() => void execute({ kind: 'cancel', nodeId: node.id, attemptId: attempt.id })}
          >
            停止本轮
          </Button>
        )}
        {!interactiveDocument &&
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
      {interactiveDocument && diskFailure && dismissedFailures.has(diskFailure.id) && (
        <div role="alert" className="space-y-2 text-sm wrap-anywhere">
          <p>{diskFailure.message}</p>
          <Button size="sm" disabled={busy} onClick={() => void execute({ kind: 'recover' })}>
            重试保存
          </Button>
        </div>
      )}
      {showAnalysisEditor ? (
        <WorkbenchRequirementAnalysis
          key={attempt?.id}
          busy={busy || analysisStopping}
          analysis={analysis}
          technical={technicalDocument}
          controlsHost={qualityDocument ? controlsHost : undefined}
          onStart={
            canStartAnalysis ? () => void execute({ kind: 'start', nodeId: node.id }) : undefined
          }
          onRetry={
            retryAnalysis
              ? () =>
                  void (attempt?.status === 'paused'
                    ? execute({ kind: 'recover' })
                    : execute(
                        {
                          kind: 'revise',
                          nodeId: node.id,
                          reason: technicalDocument ? '重试技术方案设计' : '重试首次需求分析',
                        },
                        'restart-document-authoring'
                      ))
              : undefined
          }
          terminalFailure={terminalAnalysis}
          diskSaveFailed={!!diskFailure}
          draftFailureReported={!!draftFailure}
          running={analysisBusy}
          liveMarkdown={qualityReviewRunning ? undefined : liveProgress?.markdown}
          activity={analysisActivity}
          progress={{ provider: liveProgress?.provider, animated: analysisRunning }}
          onInterrupt={
            analysisRunning && analysisJob && !qualityReviewRunning
              ? () => controlAnalysis('interrupt-requirement-analysis')
              : undefined
          }
          onFinish={
            analysisRunning && analysisJob && analysisDraft && !qualityReviewRunning
              ? () => controlAnalysis('finish-requirement-analysis')
              : undefined
          }
          quality={qualityDocument ? { reviewRunning: qualityReviewRunning } : undefined}
          visible={activePanel}
          onSaveDraft={saveDraft}
          onSubmit={qualityDocument ? submitAnalysis : submit}
        />
      ) : interactiveDocument && analysisDraft ? (
        <>
          {qualityDocument && analysis?.qualityReview && (
            <WorkbenchRequirementAcceptanceResult
              report={analysis.qualityReview}
              technical={technicalDocument}
            />
          )}
          <WorkbenchRequirementDraft markdown={analysisDraft} documentLabel={documentLabel} />
        </>
      ) : null}
      {!interactiveDocument && actions?.resume && request?.kind === 'form' && attempt && (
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
      )}
      {(!interactiveDocument || technicalDocument) && review && (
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
          documentWorkflow={documentWorkflow}
        />
      ))}
      {selected && actions && showDecision && !qualityDocument && (
        <div className="space-y-2">
          {!interactiveDocument && (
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
                {interactiveDocument
                  ? '验收通过'
                  : node.type === 'ply.development-plan'
                    ? '批准此版计划'
                    : '签收此版'}
              </Button>
            )}
            {!interactiveDocument && actions.return && (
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
      {actions && (showRevision || (!interactiveDocument && actions.reuse)) && (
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
                  const followUp = technicalDocument ? 'restart-document-authoring' : undefined;
                  if (await execute({ kind: 'revise', nodeId: node.id, reason }, followUp))
                    setReason('');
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
      {(!interactiveDocument || technicalDocument) &&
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
  notices,
}: {
  detail: DetailWithWorkflow;
  projects: ReadonlyMap<string, string>;
  execute: Invoke;
  pending: ReadonlySet<string>;
  errors: Readonly<Record<string, CommandError>>;
  notices: ReactNode;
}) {
  const queries = useQueryClient();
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
  const archive = detail.status === 'archived' ? currentWorkflowArchive(state) : null;
  const archivedNodeId = archive?.delivery.nodeId;
  const previouslyReached = new Set(
    [state.attempts, state.deliveries, state.reviews].flatMap((entries) =>
      entries.map(({ nodeId }) => nodeId)
    )
  );
  const statusByNode = (node: TemplateNode) =>
    diagramNodeStatus(node, detail, artifacts, previouslyReached, archivedNodeId);
  const diagramLanes = lanes.map((lane) =>
    lane.map((step): WorkflowDiagramNode => {
      const status =
        step.kind === 'node'
          ? statusByNode(step.node)
          : developmentStatus(step.kind === 'development' ? development.map(statusByNode) : []);
      const title =
        step.kind === 'node'
          ? state.template.workflow === 'simple' && step.node.type === 'ply.manual-acceptance'
            ? '测试'
            : titleById(step.id)
          : step.title;
      return { id: step.id, tabId: step.tabId, title, dependencies: step.dependencies, ...status };
    })
  );
  const diagramNodes = diagramLanes.flat();
  const reachedTabs = new Set(
    diagramNodes.filter((step) => !step.disabled).map((step) => step.tabId)
  );
  const stepTitles = new Map(diagramNodes.map(({ id, title }) => [id, title]));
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
  const suggestedTabId =
    (archivedNodeId && steps.find((step) => step.id === archivedNodeId)?.tabId) ||
    steps.find(
      (step) =>
        reachedTabs.has(step.tabId) &&
        (step.kind === 'node'
          ? needsAttention(step.node)
          : step.kind === 'development' && development.some(needsAttention))
    )?.tabId ||
    reachedTabs.values().next().value;
  const [tabs, setTabs] = useState(() => ({
    selected: suggestedTabId,
    visited: new Set(suggestedTabId ? [suggestedTabId] : []),
  }));
  const selectedTabId =
    tabs.selected && reachedTabs.has(tabs.selected) ? tabs.selected : suggestedTabId;
  const selectedStep = steps.find((step) => step.tabId === selectedTabId);
  const selectedDocumentWorkflow =
    selectedStep?.kind === 'node' ? getDocumentWorkflow(selectedStep.node) : undefined;
  const documentScope = useId();
  const scrollHost = useRef<HTMLDivElement>(null);
  const activeTab = useRef(selectedTabId);
  const [controlsHost, setControlsHost] = useState<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    activeTab.current = selectedTabId;
  }, [selectedTabId]);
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
    if (!reachedTabs.has(tabId) || tabId === selectedTabId) return;
    activeTab.current = tabId;
    setTabs((current) => ({
      selected: tabId,
      visited: new Set([...current.visited, ...(selectedTabId ? [selectedTabId, tabId] : [tabId])]),
    }));
  }
  function moveAfterQualitySignOff(nodeId: string) {
    const source = steps.find((step) => step.id === nodeId);
    if (!source || activeTab.current !== source.tabId) return;
    const latest = queries.getQueryData<WorkbenchDetail>(detailKey(detail.id));
    const latestState = latest?.state;
    if (!latestState || decisionsFor(latestState, nodeId)?.kind !== 'accepted') return;
    const { lanes, development } = layoutWorkbenchSteps(
      latestState.template.nodes,
      latestState.template.workflow
    );
    const next = lanes
      .flat()
      .find(
        (step) =>
          step.dependencies.includes(nodeId) &&
          (step.kind === 'node'
            ? resolveWorkflowInputs(latestState, step.node) !== null
            : step.kind === 'development' &&
              development.some((node) => resolveWorkflowInputs(latestState, node) !== null))
      );
    if (!next) return;
    activeTab.current = next.tabId;
    setTabs((current) => ({
      selected: next.tabId,
      visited: new Set([...current.visited, source.tabId, next.tabId]),
    }));
    scrollHost.current?.scrollTo({ top: 0 });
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
      const viewport = scrollHost.current;
      if (!target || !viewport) return;
      const { top, bottom } = viewport.getBoundingClientRect();
      const bounds = target.getBoundingClientRect();
      if (bounds.top < top || (bounds.bottom > bottom && bounds.height > bottom - top)) {
        viewport.scrollBy({ top: bounds.top - top });
      } else if (bounds.bottom > bottom) {
        viewport.scrollBy({ top: bounds.bottom - bottom });
      }
      target.focus({ preventScroll: true });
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
  function nodeCard(node: TemplateNode, nested: boolean, activePanel = true) {
    const selected = selectedWorkflowDelivery(state, node.id);
    return (
      <NodeCard
        key={node.id}
        node={node}
        detail={detail}
        nested={nested}
        busy={pending.has(node.id) || pending.has('*')}
        activePanel={activePanel}
        commandError={errors[node.id]?.requirementId === detail.id ? errors[node.id] : undefined}
        execute={execute}
        artifacts={artifacts}
        documents={documents}
        requestedDocumentId={pendingDocument?.id}
        projects={projects}
        titleById={titleById}
        selectedForBatch={!!selected && batchSelected.has(selected.id)}
        selectForBatch={selectForBatch}
        controlsHost={controlsHost}
        onQualitySigned={() => moveAfterQualitySignOff(node.id)}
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
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-background"
    >
      <Tabs.Root
        value={selectedTabId ?? null}
        onValueChange={(value) => {
          if (typeof value !== 'string' || value === selectedTabId || !reachedTabs.has(value))
            return;
          selectTab(value);
          scrollHost.current?.scrollTo({ top: 0 });
        }}
        className="flex min-h-0 min-w-0 flex-1 flex-col"
      >
        <header className="flex max-h-[45%] shrink-0 flex-col bg-background">
          <div className="mx-auto flex min-h-0 w-full max-w-screen-xl flex-col px-4">
            <WorkbenchFlowDiagram
              label={state.template.workflow === 'simple' ? '流程步骤' : '需求步骤'}
              lanes={diagramLanes}
              selectedTabId={selectedTabId}
            />
          </div>
        </header>
        {selectedDocumentWorkflow?.qualityKind && (
          <div
            ref={setControlsHost}
            role="group"
            aria-label={`${selectedDocumentWorkflow.label}操作`}
            className="min-w-0 shrink-0 empty:hidden"
          />
        )}
        <div
          ref={scrollHost}
          className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-y-contain"
        >
          <div className="mx-auto w-full max-w-screen-xl space-y-3 px-4 pt-3 pb-4">
            {notices}
            {steps.map((step) => (
              <Tabs.Panel
                key={step.tabId}
                value={step.tabId}
                keepMounted
                className="group/step-panel"
              >
                {step.kind !== 'planned' &&
                  (selectedTabId === step.tabId || tabs.visited.has(step.tabId)) && (
                    <div className="rounded-lg group-focus-visible/step-panel:ring-2 group-focus-visible/step-panel:ring-border-primary">
                      {step.kind === 'node'
                        ? nodeCard(step.node, false, selectedTabId === step.tabId)
                        : developmentSection(step.id, step.dependencies)}
                    </div>
                  )}
              </Tabs.Panel>
            ))}
            {!selectedDocumentWorkflow && (
              <WorkbenchRollbackStatus
                detail={detail}
                projects={projects}
                titleById={titleById}
                busy={pending.has('*') || pending.size > 0}
                onSubmit={execute}
              />
            )}
          </div>
        </div>
      </Tabs.Root>
    </section>
  );
}

function projectName(binding: ProjectBinding) {
  return projectData(getProjectStore(binding.projectId))?.name ?? binding.projectId;
}

export const WorkbenchWorkflow = observer(function WorkbenchWorkflow({
  requirementId,
  renderLegacy,
  onDeleted,
}: {
  requirementId: string;
  renderLegacy: (projectId: string, requirementId: string) => ReactNode;
  onDeleted?: (id: string) => void;
}) {
  const queries = useQueryClient();
  const query = useQuery({
    queryKey: detailKey(requirementId),
    queryFn: async () => (await getOrchestrationClient()).workbenchGet({ id: requirementId }),
    retry: false,
    structuralSharing: (old, next) => {
      const previous = old as WorkbenchDetail | undefined;
      const incoming = next as WorkbenchDetail;
      return previous && previous.revision > incoming.revision
        ? previous
        : replaceEqualDeep(previous, incoming);
    },
  });
  const [errors, setErrors] = useState<Record<string, CommandError>>({});
  const errorSequence = useRef(0);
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

  async function run(keys: string[], command: () => Promise<WorkbenchDetail>, quiet = false) {
    if (
      keys.some((key) => running.current.has(key)) ||
      running.current.has('*') ||
      (keys.includes('*') && running.current.size)
    )
      return false;
    for (const key of keys) running.current.add(key);
    const errorKey = keys[0] ?? '*';
    if (!quiet) {
      setPending((current) => new Set([...current, ...keys]));
      setErrors((current) => {
        const next = { ...current };
        for (const key of keys) delete next[key];
        return next;
      });
    }
    try {
      updateDetailCache(await command());
      if (quiet) {
        setErrors((current) => {
          if (!current[errorKey]?.savingDraft || current[errorKey].requirementId !== requirementId)
            return current;
          const next = { ...current };
          delete next[errorKey];
          return next;
        });
      }
      return true;
    } catch (error) {
      const failure = {
        requirementId,
        id: 'command:' + ++errorSequence.current,
        message: errorText(error),
        savingDraft: quiet,
      };
      setErrors((current) => ({ ...current, [errorKey]: failure }));
      return false;
    } finally {
      for (const key of keys) running.current.delete(key);
      if (!quiet)
        setPending((current) => new Set([...current].filter((key) => !keys.includes(key))));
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
  const notices = (
    <>
      {errors['*']?.requirementId === detail.id && (
        <p role="alert" className="text-sm break-words">
          {errors['*'].message}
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
    </>
  );
  return (
    <>
      <WorkbenchRequirementHeader
        key={detail.id}
        detail={detail}
        projects={projects}
        onDelete={async (deleteWorktrees) => {
          if (running.current.size) throw new Error('需求有操作尚未完成，请稍后重试。');
          running.current.add('*');
          try {
            const client = await getOrchestrationClient();
            await client.workbenchDelete({ id: detail.id, deleteWorktrees });
          } finally {
            running.current.delete('*');
          }
        }}
        onDeleted={() => {
          onDeleted?.(detail.id);
          queries.removeQueries({ queryKey: detailKey(detail.id), exact: true });
        }}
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
      {detail.state ? (
        <WorkflowNodes
          key={'workflow:' + detail.id}
          detail={{ ...detail, state: detail.state }}
          projects={projects}
          pending={pending}
          errors={errors}
          notices={notices}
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
                if (followUp === 'restart-document-authoring' && action.kind === 'revise') {
                  // Keep the reset visible if dispatch fails so the owner can retry the start.
                  updateDetailCache(latest);
                  return api.workbenchAct({
                    id: requirementId,
                    action: { kind: 'start', nodeId: action.nodeId },
                  });
                }
                return latest;
              },
              followUp === 'autosave-requirement-draft'
            )
          }
        />
      ) : (
        <div className="mx-auto min-h-0 w-full max-w-screen-xl flex-1 space-y-7 overflow-y-auto px-4 pt-2 pb-4">
          {notices}
          {detail.mode === 'legacy' && detail.projects[0] && (
            <div className="space-y-2">
              <p className="text-xs text-foreground-muted">
                兼容旧工作流：保留原角色、会话和交付历史；旧完成记录不等同于签收。
              </p>
              {renderLegacy(detail.projects[0].projectId, detail.id)}
            </div>
          )}
        </div>
      )}
    </>
  );
});
