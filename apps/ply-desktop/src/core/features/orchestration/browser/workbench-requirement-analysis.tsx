import { FloatingAgentComposer, type FloatingAgentComposerProps } from '@ply/ui/react/components';
import { Button } from '@ply/ui/react/primitives';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Shortcut } from '@core/primitives/keybindings/browser/shortcut';
import type { Json } from '../api/plugins/protocol';
import {
  validateRequirementQualityReview,
  validateTechnicalQualityReview,
} from '../api/plugins/requirement-quality';
import {
  canReviseRequirementDraft,
  hasUnappliedRequirementClarifications,
  requirementAnalysisFormSchema,
  type RequirementAnalysisCheckpoint,
} from '../api/plugins/schemas';
import { legacyRequirementCriteria } from './legacy-requirement-criteria';
import { projectStreamingRequirementMarkdown } from './project-streaming-requirement-markdown';
import { RequirementClarificationDialog } from './requirement-clarification-dialog';
import { RequirementMarkdownEditor } from './requirement-markdown-editor';
import {
  type RequirementDraftSave,
  type RequirementDraftSaveAck,
  useRequirementDraftAutosave,
} from './use-requirement-draft-autosave';
import { WorkbenchRequirementAcceptanceResult } from './workbench-requirement-acceptance-result';

const MAX_CLARIFICATION_LENGTH = 12_000;
const NO_QUESTIONS = [] as const;
type SubmittedPrompt = {
  request: string;
  feedback: string;
  draftMarkdown?: string;
  edit: number;
  confirmed: boolean;
};

export function WorkbenchRequirementDraft({
  markdown,
  documentLabel,
}: {
  markdown: string;
  documentLabel?: string;
}) {
  return <RequirementMarkdownEditor markdown={markdown} readOnly documentLabel={documentLabel} />;
}

export function WorkbenchRequirementAnalysis({
  analysis,
  technical = false,
  busy,
  terminalFailure = false,
  draftFailureReported = false,
  diskSaveFailed = false,
  running = false,
  liveMarkdown,
  activity,
  progress,
  controlsHost,
  quality,
  visible = true,
  onSaveDraft,
  onSubmit,
  onStart,
  onRetry,
  onInterrupt,
  onFinish,
}: {
  analysis?: RequirementAnalysisCheckpoint;
  technical?: boolean;
  busy: boolean;
  terminalFailure?: boolean;
  draftFailureReported?: boolean;
  diskSaveFailed?: boolean;
  running?: boolean;
  liveMarkdown?: string;
  activity?: string;
  progress?: FloatingAgentComposerProps['progress'];
  controlsHost?: HTMLDivElement | null;
  quality?: { reviewRunning: boolean };
  visible?: boolean;
  onSaveDraft?: (
    value: RequirementDraftSave,
    requestId: string
  ) => Promise<RequirementDraftSaveAck | undefined>;
  onSubmit: (value: Json, requestId?: string) => Promise<boolean>;
  onStart?: () => void;
  onRetry?: () => void;
  onInterrupt?: () => void;
  onFinish?: () => void;
}) {
  const draft = analysis?.suggestion;
  const failedBeforeDraft = !draft && (terminalFailure || draftFailureReported);
  const locked = terminalFailure || failedBeforeDraft;
  const failedPrompt =
    analysis?.pendingFeedback && analysis.draftError ? analysis.feedback : undefined;
  const questions = analysis?.clarificationQuestions ?? NO_QUESTIONS;
  const questionsKey = JSON.stringify(questions);
  const draftMarkdown = draft?.markdown;
  const documentLabel = technical ? '技术文档' : '需求文档';
  const analysisLabel = technical ? '技术方案设计' : '需求分析';
  const savedCriteria = draft && 'successCriteria' in draft ? draft.successCriteria : undefined;
  const draftCriteria = savedCriteria?.join('\n') ?? '';
  const request = running
    ? (analysis?.jobId ?? `job:${analysis?.round ?? 0}`)
    : (analysis?.formId ?? `form:${analysis?.round ?? 0}`);
  const [fields, setFields] = useState(() => ({
    request,
    questionsKey,
    running,
    draftMarkdown,
    markdown: draftMarkdown ?? '',
    prompt: failedPrompt ?? '',
    promptEdit: 0,
    submittedPrompt: undefined as SubmittedPrompt | undefined,
    conflict: false,
    agentUpdate: running ? request : undefined,
  }));

  const [saveSnapshot, setSaveSnapshot] = useState<{
    requestId: string;
    markdown: string;
  }>();
  const sending = useRef(false);
  const needsUpdatedDraft = !!analysis && hasUnappliedRequirementClarifications(analysis);
  const submission = fields.submittedPrompt;
  // A completed form can arrive directly, without a running render in between.
  // Wait for both the command acknowledgement and the applied draft.
  const promptApplied =
    submission?.confirmed &&
    submission.request !== request &&
    !running &&
    !locked &&
    !analysis?.draftError &&
    !needsUpdatedDraft &&
    !!draft &&
    (analysis?.feedback === submission.feedback || draftMarkdown !== submission.draftMarkdown);

  // Resynchronize the values without remounting the document editor, including
  // when a job yields a new draft or a save opens the next form checkpoint.
  if (
    fields.request !== request ||
    fields.running !== running ||
    fields.draftMarkdown !== draftMarkdown ||
    fields.questionsKey !== questionsKey ||
    promptApplied
  ) {
    const sameQuestions = !running && !fields.running && fields.questionsKey === questionsKey;
    const ownSave =
      !!saveSnapshot &&
      request !== saveSnapshot.requestId &&
      draftMarkdown === saveSnapshot.markdown;
    const localChanges = fields.markdown !== (fields.draftMarkdown ?? '');
    const conflict =
      !running &&
      !ownSave &&
      localChanges &&
      (fields.conflict || (!fields.running && draftMarkdown !== fields.draftMarkdown));
    const keepLocalDraft =
      terminalFailure ||
      (running && !analysis) ||
      ownSave ||
      conflict ||
      (sameQuestions && localChanges && draftMarkdown === fields.draftMarkdown);
    const newerPrompt = submission && fields.promptEdit !== submission.edit;
    const keepLocalPrompt = sameQuestions && fields.promptEdit > 0;
    setFields({
      ...fields,
      request,
      questionsKey,
      running,
      draftMarkdown,
      markdown: keepLocalDraft ? fields.markdown : (draftMarkdown ?? ''),
      prompt: newerPrompt
        ? fields.prompt
        : promptApplied
          ? ''
          : keepLocalPrompt
            ? fields.prompt
            : (failedPrompt ??
              (submission || running || terminalFailure || sameQuestions ? fields.prompt : '')),
      submittedPrompt: promptApplied ? undefined : submission,
      conflict,
      agentUpdate: running ? request : fields.agentUpdate,
    });
  }

  const asking = questions.length > 0;
  const showEditor = running || locked || !!draft || (!!analysis && !analysis.canRevise && !asking);
  const { markdown, prompt, agentUpdate, conflict } = fields;
  const baselineMarkdown = draftMarkdown ?? markdown;
  const visibleMarkdown = running
    ? liveMarkdown === undefined
      ? baselineMarkdown
      : projectStreamingRequirementMarkdown(baselineMarkdown, liveMarkdown)
    : markdown;
  const edited = markdown !== (draftMarkdown ?? '');
  const successCriteria = useMemo(
    () =>
      quality || savedCriteria?.length
        ? (savedCriteria ?? [])
        : legacyRequirementCriteria(markdown),
    [quality, markdown, savedCriteria]
  );
  const canRetry =
    !running &&
    !terminalFailure &&
    !conflict &&
    !!analysis?.canRevise &&
    !!analysis.draftError &&
    !asking &&
    (draftFailureReported || !draft || !!analysis.sourceMaterialDraft || needsUpdatedDraft);
  const canCompose =
    !running &&
    !locked &&
    !conflict &&
    !!analysis &&
    (asking
      ? analysis.canRevise && !analysis.clarificationEnded
      : canReviseRequirementDraft(analysis));
  const showSubmit =
    !running && !locked && !conflict && showEditor && !needsUpdatedDraft && !asking;
  const submit = requirementAnalysisFormSchema.safeParse({
    kind: quality ? 'review-quality' : 'submit',
    markdown,
    ...(!quality && { successCriteria }),
  });
  const canReview = !!quality && showSubmit && !!draft && submit.success;
  const report = quality && !running && !edited ? analysis?.qualityReview : undefined;
  const passed =
    !!report &&
    (technical ? validateTechnicalQualityReview : validateRequirementQualityReview)(
      report.rules,
      report.result
    ) &&
    report.result.checks.every((check) => check.passed);
  const canSign = passed && showSubmit && !!analysis?.formId;
  const hasReviewed = !!(
    analysis?.qualityReviewAttempted ||
    analysis?.qualityReview ||
    analysis?.qualityError
  );
  const hasDraft = !!draft;
  const saveInput = useMemo(() => {
    if (!hasDraft || running || locked || conflict || !edited) return;
    const candidate = { kind: 'save' as const, markdown };
    return requirementAnalysisFormSchema.safeParse(candidate).success ? candidate : undefined;
  }, [hasDraft, running, locked, conflict, edited, markdown]);
  const autosave = useRequirementDraftAutosave({
    requestId: analysis?.formId,
    markdown,
    criteria: draftCriteria,
    input: saveInput,
    busy,
    visible,
    save: onSaveDraft,
    onStart: setSaveSnapshot,
  });
  const controlBusy = busy || autosave.queuedAction;
  const view = useRef({
    markdown,
    successCriteria,
    edited,
    conflict,
    onSubmit,
    running,
    questionsKey,
    canCompose,
    canRetry,
    showSubmit,
    canReview,
    canSign,
  });
  useLayoutEffect(() => {
    view.current = {
      markdown,
      successCriteria,
      edited,
      conflict,
      onSubmit,
      running,
      questionsKey,
      canCompose,
      canRetry,
      showSubmit,
      canReview,
      canSign,
    };
  });

  function sendAction(
    action:
      | { kind: 'submit' }
      | { kind: 'review-quality' }
      | { kind: 'sign-quality' }
      | { kind: 'retry' }
      | { kind: 'revise'; feedback: string }
      | { kind: 'clarify'; answers: (string | null)[] }
  ) {
    return autosave.runAction(async (requestId) => {
      const latest = view.current;
      if (
        latest.conflict ||
        latest.running ||
        latest.questionsKey !== questionsKey ||
        (action.kind === 'submit' && !latest.showSubmit) ||
        (action.kind === 'review-quality' && !latest.canReview) ||
        (action.kind === 'sign-quality' && !latest.canSign) ||
        (action.kind === 'retry' && !latest.canRetry) ||
        ((action.kind === 'clarify' || action.kind === 'revise') && !latest.canCompose)
      )
        return false;
      const full =
        action.kind === 'submit'
          ? { ...action, markdown: latest.markdown, successCriteria: latest.successCriteria }
          : action.kind === 'review-quality'
            ? { ...action, markdown: latest.markdown }
            : {
                ...action,
                ...(latest.edited && { markdown: latest.markdown }),
              };
      const parsed = requirementAnalysisFormSchema.safeParse(full);
      return (
        parsed.success &&
        (requestId ? latest.onSubmit(parsed.data, requestId) : latest.onSubmit(parsed.data))
      );
    });
  }

  function send(value: string) {
    const message = value.trim();
    if (controlBusy || sending.current || !canSend || !message) return;
    const pending: SubmittedPrompt = {
      request,
      feedback: message,
      draftMarkdown,
      edit: fields.promptEdit,
      confirmed: false,
    };
    sending.current = true;
    setFields((current) => ({ ...current, submittedPrompt: pending }));
    function acknowledge(success: boolean) {
      sending.current = false;
      setFields((current) =>
        current.submittedPrompt === pending
          ? { ...current, submittedPrompt: success ? { ...pending, confirmed: true } : undefined }
          : current
      );
    }
    void sendAction({ kind: 'revise', feedback: message }).then(acknowledge, () =>
      acknowledge(false)
    );
  }

  const trimmed = prompt.trim();
  const submittedPromptFailed =
    submission?.confirmed && submission.request !== request && failedPrompt === submission.feedback;
  const canSend =
    canCompose &&
    !asking &&
    (!submission || fields.promptEdit !== submission.edit || submittedPromptFailed) &&
    trimmed.length > 0 &&
    trimmed.length <= MAX_CLARIFICATION_LENGTH;
  const saveLabel = conflict
    ? '草稿有更新，未覆盖新版。请复制本地修改后重新打开需求。'
    : autosave.status === 'action-blocked'
      ? '保存失败，未执行当前操作。内容已保留，可重试。'
      : autosave.status === 'saving'
        ? '保存中…'
        : edited
          ? autosave.status === 'failed'
            ? '未保存，离开编辑区可重试。'
            : '未保存'
          : autosave.status === 'saved'
            ? diskSaveFailed
              ? '工作稿未写入文件'
              : '已保存'
            : undefined;

  const finishLegacy = running
    ? onFinish
    : showSubmit
      ? () => {
          if (!controlBusy && submit.success) void sendAction({ kind: 'submit' });
        }
      : undefined;
  function retryDraft() {
    if (controlBusy) return;
    if (onRetry) onRetry();
    else void sendAction({ kind: 'retry' });
  }

  const waitingToStart = !!quality && !!onStart;
  const showComposer =
    waitingToStart ||
    running ||
    !!activity ||
    (quality ? asking || showEditor : !asking && showEditor);
  const hasAnalysisActions = !!(onStart || onRetry || canRetry);
  const actionButtons = (
    <>
      {onStart && (
        <Button size="sm" type="button" variant="primary" disabled={controlBusy} onClick={onStart}>
          {quality ? (technical ? '启动设计' : '启动分析') : '生成需求文档'}
        </Button>
      )}
      {(onRetry || canRetry) && (
        <Button size="sm" type="button" disabled={controlBusy} onClick={retryDraft}>
          {onRetry ? '重试' : '重新生成草稿'}
        </Button>
      )}
      {quality && running && onFinish && (
        <Button size="sm" type="button" disabled={controlBusy} onClick={onFinish}>
          结束澄清
        </Button>
      )}
      {quality && !canSign && (draft || quality.reviewRunning) && (
        <Button
          size="sm"
          type="button"
          disabled={controlBusy || !canReview}
          onClick={() => void sendAction({ kind: 'review-quality' })}
        >
          {quality.reviewRunning ? '验收中…' : hasReviewed ? '重新验收' : '开始验收'}
        </Button>
      )}
      {quality && canSign && (
        <Button
          size="sm"
          type="button"
          variant="primary"
          disabled={controlBusy}
          onClick={() => void sendAction({ kind: 'sign-quality' })}
        >
          签收
        </Button>
      )}
    </>
  );
  const composer = (
    <FloatingAgentComposer
      className={quality ? 'static m-0 max-w-none min-w-0 p-0' : 'w-4/5 max-w-[43.2rem] min-w-0'}
      multiline={{
        sendShortcut: <Shortcut hotkey="Shift+Enter" bare />,
        newlineHint: 'Enter 换行',
      }}
      progress={progress}
      actions={quality || hasAnalysisActions ? actionButtons : undefined}
      value={prompt}
      onChange={(value) => {
        if (canCompose)
          setFields((current) => ({
            ...current,
            prompt: value,
            promptEdit: current.promptEdit + 1,
          }));
      }}
      onSend={send}
      onInterrupt={running ? onInterrupt : undefined}
      onFinish={quality ? undefined : finishLegacy}
      running={running}
      activity={activity}
      disabled={controlBusy || locked}
      inputReadOnly={!canCompose || asking}
      canSend={canSend}
      canFinish={running ? !!onFinish : submit.success}
      label={asking ? '澄清回答' : '补充澄清'}
      interruptLabel="停止"
      escapeInterruptShortcut={<Shortcut hotkey="Escape" bare />}
      placeholder={
        waitingToStart
          ? technical
            ? '启动设计后可以补充澄清'
            : '启动分析后可以补充澄清'
          : asking
            ? '请先回答澄清问题'
            : canCompose
              ? '补充澄清'
              : ''
      }
      finishLabel={running ? '结束澄清' : '开始验收'}
      maxLength={MAX_CLARIFICATION_LENGTH}
    />
  );
  const controls = quality && (showComposer || hasAnalysisActions) && (
    <div className="mx-auto w-full max-w-screen-xl min-w-0 px-4 pt-2">
      <div className="mx-auto w-4/5 min-w-0">
        {showComposer ? (
          composer
        ) : (
          <div className="flex flex-wrap items-center justify-end gap-1">{actionButtons}</div>
        )}
      </div>
    </div>
  );

  return (
    <div
      className="min-w-0 space-y-4"
      onBlur={(event) => {
        if (
          !(event.relatedTarget instanceof Node) ||
          (!event.currentTarget.contains(event.relatedTarget) &&
            !controlsHost?.contains(event.relatedTarget))
        )
          autosave.flush();
      }}
    >
      {quality &&
        visible &&
        (controlsHost
          ? createPortal(controls, controlsHost)
          : controlsHost === undefined && controls)}
      {!quality && !showComposer && hasAnalysisActions && (
        <div className="mx-auto flex w-4/5 max-w-[43.2rem] min-w-0 flex-wrap items-center gap-2">
          {actionButtons}
        </div>
      )}
      {report && <WorkbenchRequirementAcceptanceResult report={report} technical={technical} />}
      {!analysis && !running && !activity && !terminalFailure && !onStart && !onRetry && (
        <p role="alert">无法读取本轮{analysisLabel}。请重新读取工作流后重试。</p>
      )}
      {!running &&
        !draftFailureReported &&
        !terminalFailure &&
        analysis?.draftError &&
        analysis.draftError !== activity && (
          <p role="alert" className="text-sm wrap-anywhere whitespace-pre-wrap">
            {analysis.draftError}
          </p>
        )}
      {showEditor && (
        <RequirementMarkdownEditor
          markdown={visibleMarkdown}
          documentLabel={documentLabel}
          readOnly={running || busy || locked || (!!quality && autosave.queuedAction)}
          onChange={(value) => {
            if (!running && !busy && !locked && (!quality || !autosave.queuedAction))
              setFields((current) => ({ ...current, markdown: value }));
          }}
          agentUpdate={agentUpdate}
        />
      )}
      {!quality && showSubmit && !!markdown.trim() && successCriteria.length === 0 && (
        <p className="text-xs text-foreground-muted">
          请在需求正文的「可验证结果」章节中写明预期结果，再开始验收。
        </p>
      )}
      {!running && draft && saveLabel && (
        <p role="status" className="text-xs text-foreground-muted">
          {saveLabel}
        </p>
      )}
      {!running && analysis?.qualityError && (
        <p role="alert" className="text-sm wrap-anywhere whitespace-pre-wrap">
          {analysis.qualityError}
        </p>
      )}
      {asking && !running && !locked && (
        <RequirementClarificationDialog
          questions={questions}
          title={technical ? '技术方案澄清' : '需求澄清'}
          requestKey={questionsKey}
          visible={visible}
          disabled={controlBusy || conflict}
          onSubmit={(answers) => sendAction({ kind: 'clarify', answers })}
        />
      )}
      {!quality && showComposer && composer}
    </div>
  );
}
