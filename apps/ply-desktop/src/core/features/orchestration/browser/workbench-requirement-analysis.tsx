import { FloatingAgentComposer } from '@ply/ui/react/components';
import { Button } from '@ply/ui/react/primitives';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Json } from '../api/plugins/protocol';
import {
  hasUnappliedRequirementClarifications,
  requirementAnalysisFormSchema,
  type RequirementAnalysisCheckpoint,
} from '../api/plugins/schemas';
import { projectStreamingRequirementMarkdown } from './project-streaming-requirement-markdown';
import { RequirementClarificationDialog } from './requirement-clarification-dialog';
import { RequirementMarkdownEditor } from './requirement-markdown-editor';
import {
  type RequirementDraftSave,
  type RequirementDraftSaveAck,
  useRequirementDraftAutosave,
} from './use-requirement-draft-autosave';
import { WorkbenchField, WorkbenchTextarea } from './workbench-plan-editor';

const MAX_CLARIFICATION_LENGTH = 12_000;
const NO_QUESTIONS = [] as const;

export function WorkbenchRequirementDraft({
  markdown,
}: {
  markdown: string;
  sourceMaterial?: boolean;
}) {
  return <RequirementMarkdownEditor markdown={markdown} readOnly />;
}

export function WorkbenchRequirementAnalysis({
  analysis,
  busy,
  terminalFailure = false,
  draftFailureReported = false,
  diskSaveFailed = false,
  running = false,
  liveMarkdown,
  activity,
  visible = true,
  onSaveDraft,
  onSubmit,
  onInterrupt,
  onFinish,
}: {
  analysis?: RequirementAnalysisCheckpoint;
  busy: boolean;
  terminalFailure?: boolean;
  draftFailureReported?: boolean;
  diskSaveFailed?: boolean;
  running?: boolean;
  liveMarkdown?: string;
  activity?: string;
  visible?: boolean;
  onSaveDraft?: (
    value: RequirementDraftSave,
    requestId: string
  ) => Promise<RequirementDraftSaveAck | undefined>;
  onSubmit: (value: Json, requestId?: string) => Promise<boolean>;
  onInterrupt?: () => void;
  onFinish?: () => void;
}) {
  const draft = analysis?.suggestion;
  const failedBeforeDraft = !draft && (terminalFailure || draftFailureReported);
  const locked = terminalFailure || failedBeforeDraft;
  const failedPrompt =
    draftFailureReported && analysis?.pendingFeedback ? analysis.feedback : undefined;
  const questions = analysis?.clarificationQuestions ?? NO_QUESTIONS;
  const questionsKey = JSON.stringify(questions);
  const draftMarkdown = draft?.markdown;
  const draftCriteria = draft?.successCriteria.join('\n') ?? '';
  const request = running
    ? (analysis?.jobId ?? `job:${analysis?.round ?? 0}`)
    : (analysis?.formId ?? `form:${analysis?.round ?? 0}`);
  const [fields, setFields] = useState(() => ({
    request,
    questionsKey,
    running,
    draftMarkdown,
    draftCriteria,
    markdown: draftMarkdown ?? '',
    criteria: draftCriteria,
    prompt: failedPrompt ?? '',
    conflict: false,
    agentUpdate: running ? request : undefined,
  }));

  const [saveSnapshot, setSaveSnapshot] = useState<{
    requestId: string;
    markdown: string;
    criteria: string;
  }>();

  // Resynchronize the values without remounting the document editor, including
  // when a job yields a new draft or a save opens the next form checkpoint.
  if (
    fields.request !== request ||
    fields.running !== running ||
    fields.draftMarkdown !== draftMarkdown ||
    fields.draftCriteria !== draftCriteria ||
    fields.questionsKey !== questionsKey
  ) {
    const sameQuestions = !running && !fields.running && fields.questionsKey === questionsKey;
    const ownSave =
      !!saveSnapshot &&
      request !== saveSnapshot.requestId &&
      draftMarkdown === saveSnapshot.markdown &&
      draftCriteria === saveSnapshot.criteria;
    const localChanges =
      fields.markdown !== (fields.draftMarkdown ?? '') || fields.criteria !== fields.draftCriteria;
    const conflict =
      !running &&
      !ownSave &&
      localChanges &&
      (fields.conflict ||
        (!fields.running &&
          (draftMarkdown !== fields.draftMarkdown || draftCriteria !== fields.draftCriteria)));
    const keepLocalDraft =
      terminalFailure ||
      (running && !analysis) ||
      ownSave ||
      conflict ||
      (sameQuestions &&
        localChanges &&
        draftMarkdown === fields.draftMarkdown &&
        draftCriteria === fields.draftCriteria);
    setFields({
      request,
      questionsKey,
      running,
      draftMarkdown,
      draftCriteria,
      markdown: keepLocalDraft ? fields.markdown : (draftMarkdown ?? ''),
      criteria: keepLocalDraft ? fields.criteria : draftCriteria,
      prompt: failedPrompt ?? (running || terminalFailure || sameQuestions ? fields.prompt : ''),
      conflict,
      agentUpdate: running ? request : fields.agentUpdate,
    });
  }

  const asking = questions.length > 0;
  const showEditor = running || locked || !!draft || (!!analysis && !analysis.canRevise && !asking);
  const showComposer = running || asking || showEditor;
  const needsUpdatedDraft = !!analysis && hasUnappliedRequirementClarifications(analysis);
  const showCriteria = !running && !locked && !asking && !needsUpdatedDraft;
  const { markdown, criteria, prompt, agentUpdate, conflict } = fields;
  const baselineMarkdown = draftMarkdown ?? markdown;
  const visibleMarkdown = running
    ? liveMarkdown === undefined
      ? baselineMarkdown
      : projectStreamingRequirementMarkdown(baselineMarkdown, liveMarkdown)
    : markdown;
  const edited = markdown !== (draftMarkdown ?? '');
  const parsedCriteria = useMemo(
    () =>
      criteria
        .split('\n')
        .map((item) => item.trim())
        .filter(Boolean),
    [criteria]
  );
  const criteriaEdited = showCriteria && parsedCriteria.join('\n') !== draftCriteria;
  const successCriteria = criteriaEdited ? parsedCriteria : (draft?.successCriteria ?? []);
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
    !!analysis?.canRevise &&
    (asking || (!!draft && !needsUpdatedDraft && !analysis.clarificationEnded));
  const showSubmit =
    !running && !locked && !conflict && showEditor && !needsUpdatedDraft && !asking;
  const submit = requirementAnalysisFormSchema.safeParse({
    kind: 'submit',
    markdown,
    successCriteria,
  });
  const hasDraft = !!draft;
  const saveInput = useMemo(() => {
    if (!hasDraft || running || locked || conflict || (!edited && !criteriaEdited)) return;
    const candidate = {
      kind: 'save' as const,
      markdown,
      ...(criteriaEdited && { successCriteria: parsedCriteria }),
    };
    return requirementAnalysisFormSchema.safeParse(candidate).success ? candidate : undefined;
  }, [hasDraft, running, locked, conflict, edited, criteriaEdited, markdown, parsedCriteria]);
  const autosave = useRequirementDraftAutosave({
    requestId: analysis?.formId,
    markdown,
    criteria: successCriteria.join('\n'),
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
    criteriaEdited,
    conflict,
    onSubmit,
    running,
    questionsKey,
    canCompose,
    canRetry,
    showSubmit,
  });
  useLayoutEffect(() => {
    view.current = {
      markdown,
      successCriteria,
      edited,
      criteriaEdited,
      conflict,
      onSubmit,
      running,
      questionsKey,
      canCompose,
      canRetry,
      showSubmit,
    };
  });

  function sendAction(
    action:
      | { kind: 'submit' }
      | { kind: 'retry' }
      | { kind: 'revise'; feedback: string }
      | { kind: 'clarify'; answers: string[] }
  ) {
    return autosave.runAction(async (requestId) => {
      const latest = view.current;
      if (
        latest.conflict ||
        latest.running ||
        latest.questionsKey !== questionsKey ||
        (action.kind === 'submit' && !latest.showSubmit) ||
        (action.kind === 'retry' && !latest.canRetry) ||
        ((action.kind === 'clarify' || action.kind === 'revise') && !latest.canCompose)
      )
        return false;
      const full =
        action.kind === 'submit'
          ? { ...action, markdown: latest.markdown, successCriteria: latest.successCriteria }
          : {
              ...action,
              ...(latest.edited && { markdown: latest.markdown }),
              ...(action.kind === 'revise' &&
                latest.criteriaEdited && {
                  successCriteria: latest.successCriteria,
                }),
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
    if (
      controlBusy ||
      !canCompose ||
      asking ||
      !message ||
      message.length > MAX_CLARIFICATION_LENGTH
    )
      return;
    void sendAction({ kind: 'revise', feedback: message });
  }

  const trimmed = prompt.trim();
  const canSend =
    canCompose && !asking && trimmed.length > 0 && trimmed.length <= MAX_CLARIFICATION_LENGTH;
  const finish = running
    ? onFinish
    : showSubmit
      ? () => {
          if (!controlBusy && submit.success) void sendAction({ kind: 'submit' });
        }
      : undefined;
  const saveLabel = conflict
    ? '草稿有更新，未覆盖新版。请复制本地修改后重新打开需求。'
    : autosave.status === 'action-blocked'
      ? '保存失败，未执行当前操作。内容已保留，可重试。'
      : autosave.status === 'saving'
        ? '保存中…'
        : edited || criteriaEdited
          ? autosave.status === 'failed'
            ? '未保存，离开编辑区可重试。'
            : '未保存'
          : autosave.status === 'saved'
            ? diskSaveFailed
              ? '工作稿未写入文件'
              : '已保存'
            : undefined;

  if (!analysis && !running && !terminalFailure) {
    return <p role="alert">无法读取本轮需求分析。请重新读取工作流后重试。</p>;
  }

  return (
    <div
      className="min-w-0 space-y-4"
      onBlur={(event) => {
        if (
          !(event.relatedTarget instanceof Node) ||
          !event.currentTarget.contains(event.relatedTarget)
        )
          autosave.flush();
      }}
    >
      {!running && !draftFailureReported && !terminalFailure && analysis?.draftError && (
        <p role="alert" className="text-sm wrap-anywhere whitespace-pre-wrap">
          {analysis.draftError}
        </p>
      )}
      {showEditor && (
        <RequirementMarkdownEditor
          markdown={visibleMarkdown}
          readOnly={running || busy || locked}
          onChange={(value) => {
            if (!running && !busy && !locked)
              setFields((current) => ({ ...current, markdown: value }));
          }}
          agentUpdate={agentUpdate}
        />
      )}
      {!running && showEditor && showCriteria && (
        <WorkbenchField title="验收标准（每行一项）">
          <WorkbenchTextarea
            value={criteria}
            onChange={(value) => setFields((current) => ({ ...current, criteria: value }))}
            readOnly={busy}
            required
          />
        </WorkbenchField>
      )}
      {!running && draft && saveLabel && (
        <p role="status" className="text-xs text-foreground-muted">
          {saveLabel}
        </p>
      )}
      {canRetry && (
        <Button
          size="sm"
          type="button"
          disabled={controlBusy}
          onClick={() => {
            if (!controlBusy) void sendAction({ kind: 'retry' });
          }}
        >
          重新生成草稿
        </Button>
      )}
      {asking && !running && !locked && (
        <RequirementClarificationDialog
          questions={questions}
          requestKey={questionsKey}
          visible={visible}
          disabled={controlBusy || conflict}
          onSubmit={(answers) => sendAction({ kind: 'clarify', answers })}
        />
      )}
      {showComposer && (!asking || running) && (
        <FloatingAgentComposer
          value={prompt}
          onChange={(value) => {
            if (canCompose) setFields((current) => ({ ...current, prompt: value }));
          }}
          onSend={send}
          onInterrupt={running ? onInterrupt : undefined}
          onFinish={finish}
          running={running}
          activity={activity}
          disabled={controlBusy || locked}
          inputReadOnly={!canCompose}
          canSend={canSend}
          canFinish={running ? !!onFinish : submit.success}
          label={asking ? '澄清回答' : '补充澄清'}
          placeholder={canCompose ? (asking ? '输入回答' : '补充澄清') : ''}
          finishLabel={running ? '结束澄清' : '开始验收'}
          maxLength={MAX_CLARIFICATION_LENGTH}
        />
      )}
    </div>
  );
}
