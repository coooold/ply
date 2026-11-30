import type { z } from 'zod';
import { AUTHORING_DRAFT } from '../../../api/plugins/capabilities';
import {
  assertEvent,
  deliver,
  fail,
  publish,
  read,
  waitForm,
  waitJob,
} from '../../../api/plugins/handler-support';
import type {
  AttemptContext,
  Bindings,
  GrantedHost,
  Json,
  NodeHandler,
  Outcome,
  Ref,
} from '../../../api/plugins/protocol';
import {
  REQUIREMENT_ANALYSIS_FINISHED,
  REQUIREMENT_ANALYSIS_INTERRUPTED,
  authoringResultSchema,
  canReviseRequirementDraft,
  hasUnappliedRequirementClarifications,
  requirementAnalysisCheckpointSchema,
  requirementAnalysisClarificationSchema,
  requirementAnalysisFormSchema,
  requirementAnalysisQuestionText,
  type JobRequest,
  type RequirementAnalysisCheckpoint,
} from '../../../api/plugins/schemas';

type Checkpoint = Omit<RequirementAnalysisCheckpoint, 'formId' | 'jobId'>;
type Draft = NonNullable<Checkpoint['suggestion']>;
type ReviewResult = NonNullable<Checkpoint['qualityReview']>['result'];
type Form = z.infer<typeof requirementAnalysisFormSchema>;
type AuthoringRequest = JobRequest<typeof AUTHORING_DRAFT.id>;

type DocumentAnalysisStart = Pick<
  Checkpoint,
  'documentInstructions' | 'suggestion' | 'feedback' | 'qualityGate' | 'qualityReviewAttempted'
>;

type DocumentAnalysisOptions = {
  /** Existing operation prefixes are part of persisted replay identities. */
  key: string;
  kind: 'requirement.doc' | 'technical.doc';
  documentName: string;
  formKind: string;
  draftKind: string;
  proofKind: string;
  draftReasons: { start: string; continue: string };
  readStart(ctx: AttemptContext, host: GrantedHost, gated: boolean): Promise<DocumentAnalysisStart>;
  draftContext(
    ctx: AttemptContext,
    state: Checkpoint
  ): Pick<AuthoringRequest, 'requirementAnalysis' | 'technicalAnalysis'>;
  parseDraft(value: Json): Draft | undefined;
  parseReview(ctx: AttemptContext, rules: readonly string[], value: Json): ReviewResult | undefined;
  checkMarkdown(
    markdown: string,
    instructions: string,
    phase: 'finish' | 'review'
  ): string | undefined;
  publishDocument(
    ctx: AttemptContext,
    host: GrantedHost,
    draft: Draft,
    result: ReviewResult
  ): Promise<(Bindings & { document: [Ref] }) | undefined>;
  submitLegacy?(input: {
    ctx: AttemptContext;
    host: GrantedHost;
    current: Checkpoint;
    next: Checkpoint;
    input: Extract<Form, { kind: 'submit' }>;
    reviewDraft: (host: GrantedHost, state: Checkpoint) => Promise<Outcome>;
  }): Promise<Outcome>;
};

function checkpointPayload(state: Checkpoint): Record<string, Json> {
  const {
    documentInstructions,
    round,
    canRevise,
    clarificationEnded,
    suggestion,
    sourceMaterialDraft,
    manualDraft,
    clarificationQuestions,
    feedback,
    pendingFeedback,
    pendingClarification,
    answers,
    draftError,
    draftFailure,
    qualityGate,
    qualityReviewPending,
    qualityReviewAttempted,
    qualityReview,
    qualityError,
  } = state;
  return {
    documentInstructions,
    round,
    canRevise,
    ...(clarificationEnded === undefined ? {} : { clarificationEnded }),
    ...(suggestion === undefined ? {} : { suggestion }),
    ...(sourceMaterialDraft === undefined ? {} : { sourceMaterialDraft }),
    ...(manualDraft === undefined ? {} : { manualDraft }),
    ...(clarificationQuestions === undefined ? {} : { clarificationQuestions }),
    ...(feedback === undefined ? {} : { feedback }),
    ...(pendingFeedback === undefined ? {} : { pendingFeedback }),
    ...(pendingClarification === undefined ? {} : { pendingClarification }),
    ...(answers === undefined ? {} : { answers }),
    ...(draftError === undefined ? {} : { draftError }),
    ...(draftFailure === undefined ? {} : { draftFailure }),
    ...(qualityGate === undefined ? {} : { qualityGate }),
    ...(qualityReviewPending === undefined ? {} : { qualityReviewPending }),
    ...(qualityReviewAttempted === undefined ? {} : { qualityReviewAttempted }),
    ...(qualityReview === undefined ? {} : { qualityReview }),
    ...(qualityError === undefined ? {} : { qualityError }),
  };
}

export function documentAnalysisHandler(
  options: DocumentAnalysisOptions,
  gated: boolean
): Extract<NodeHandler, { mode: 'resumable' }> {
  const { key, kind, documentName, formKind, draftKind, proofKind } = options;
  const analysisName = kind === 'requirement.doc' ? '需求' : '技术方案';
  function finishClarification(host: GrantedHost, state: Checkpoint, stoppedJob: boolean) {
    const suggestion = state.suggestion;
    // Before a successful new draft, answers to critical questions are not yet
    // reflected in the document. Ending cannot turn them into accepted changes.
    if (
      !suggestion ||
      (!state.qualityGate &&
        !('successCriteria' in suggestion && suggestion.successCriteria.length)) ||
      state.clarificationQuestions?.length ||
      state.pendingClarification ||
      hasUnappliedRequirementClarifications({ ...state, pendingFeedback: undefined }) ||
      options.checkMarkdown(suggestion.markdown, state.documentInstructions, 'finish')
    ) {
      return reviewDraft(host, {
        ...state,
        draftError: !suggestion
          ? `尚未生成完整${analysisName}稿，请重新生成后再结束澄清。`
          : `请完成关键澄清并保留完整${analysisName}稿后再结束。`,
      });
    }
    return reviewDraft(host, {
      ...state,
      clarificationEnded: true,
      ...(stoppedJob && { pendingFeedback: undefined, feedback: undefined }),
      draftError: undefined,
    });
  }

  function reviewDraft(host: GrantedHost, state: Checkpoint) {
    const { round, suggestion, clarificationQuestions, draftError, qualityReview, qualityError } =
      state;
    const reason = clarificationQuestions?.length
      ? `请回答关键的${analysisName}澄清问题`
      : hasUnappliedRequirementClarifications(state)
        ? '已记录澄清信息，请重新生成草稿后再验收'
        : qualityError
          ? `${analysisName}质量验收未完成，可重试`
          : qualityReview
            ? qualityReview.result.checks.every(({ passed }) => passed)
              ? `${analysisName}验收通过，等待负责人签收`
              : `${analysisName}验收未通过，请澄清或修改后重新验收`
            : suggestion
              ? `请核对${analysisName}草稿后开始验收`
              : draftError
                ? `${analysisName}草稿生成失败`
                : `${analysisName}分析 Agent 不可用，请人工填写${analysisName}草稿`;
    return waitForm(
      host,
      key + '-review-' + round,
      formKind,
      reason,
      checkpointPayload(state),
      formKind + ':' + round
    );
  }

  function runDraft(ctx: AttemptContext, host: GrantedHost, state: Checkpoint) {
    if (!state.canRevise) return reviewDraft(host, state);
    const continuing =
      state.round > 0 && (state.suggestion || state.feedback || state.answers?.length);
    return waitJob(
      host,
      key + '-draft-' + state.round,
      AUTHORING_DRAFT,
      continuing ? options.draftReasons.continue : options.draftReasons.start,
      {
        kind,
        inputs: ctx.inputs,
        documentInstructions: state.documentInstructions,
        ...options.draftContext(ctx, state),
      },
      checkpointPayload({
        ...state,
        draftError: undefined,
        draftFailure: undefined,
        qualityReview: undefined,
        qualityError: undefined,
      })
    );
  }

  async function startQualityReview(
    ctx: AttemptContext,
    host: GrantedHost,
    current: Checkpoint,
    markdown: string
  ) {
    const next = { ...current, round: current.round + 1, qualityError: undefined };
    const rules = current.qualityGate;
    if (!rules) {
      return reviewDraft(host, {
        ...next,
        draftError: `当前锁定版本不支持${analysisName}质量门禁。`,
      });
    }
    if (current.clarificationQuestions?.length || hasUnappliedRequirementClarifications(current)) {
      return reviewDraft(host, { ...next, qualityError: '请先完成关键澄清并将结论更新到正文。' });
    }
    if (!current.suggestion) {
      return reviewDraft(host, { ...next, qualityError: `请先生成完整${analysisName}稿。` });
    }

    const suggestion = { ...current.suggestion, markdown };
    const changed = current.suggestion.markdown !== markdown;
    const edited = {
      ...next,
      suggestion,
      qualityReview: changed ? undefined : current.qualityReview,
    };
    if (changed) {
      await publish(host, key + '-draft-output-' + next.round, draftKind, suggestion);
    }
    const issue = options.checkMarkdown(markdown, current.documentInstructions, 'review');
    if (issue) return reviewDraft(host, { ...edited, qualityError: issue });
    if (!host.jobs?.has(AUTHORING_DRAFT)) {
      return reviewDraft(host, {
        ...edited,
        qualityError: '只读验收 Agent 暂不可用，无法开始验收。',
      });
    }
    return waitJob(
      host,
      key + '-quality-review-' + next.round,
      AUTHORING_DRAFT,
      `Agent 正在验收${documentName}质量`,
      {
        kind,
        inputs: ctx.inputs,
        requirementQualityReview: { rules, markdown },
      },
      checkpointPayload({
        ...edited,
        clarificationEnded: undefined,
        qualityReview: undefined,
        qualityReviewPending: true,
        qualityReviewAttempted: true,
      })
    );
  }

  function finishQualityReview(
    ctx: AttemptContext,
    host: GrantedHost,
    current: Checkpoint,
    result: ReturnType<typeof authoringResultSchema.parse>
  ) {
    const { qualityGate: rules, suggestion } = current;
    // Advance before reopening the form: a failed/invalid check can be retried with
    // new form and job IDs, but replay of this result still uses the same artifacts.
    const next = { ...current, qualityReviewPending: undefined, round: current.round + 1 };
    if (result.kind === 'runner-error') {
      return reviewDraft(host, { ...next, qualityError: result.message });
    }
    const validated =
      rules && result.origin === undefined
        ? options.parseReview(ctx, rules, result.value)
        : undefined;
    if (!rules || !suggestion || !validated) {
      return reviewDraft(host, {
        ...next,
        qualityError: 'Agent 未返回完整有效的逐条验收结果，请重试。',
      });
    }
    return reviewDraft(host, { ...next, qualityReview: { rules, result: validated } });
  }

  async function signQualityReview(ctx: AttemptContext, host: GrantedHost, current: Checkpoint) {
    const { qualityGate: rules, qualityReview: report, suggestion } = current;
    if (
      !rules ||
      !report ||
      !suggestion ||
      current.clarificationQuestions?.length ||
      hasUnappliedRequirementClarifications(current) ||
      report.rules.length !== rules.length ||
      report.rules.some((rule, index) => rule !== rules[index]) ||
      !options.parseReview(ctx, rules, report.result) ||
      !report.result.checks.every(({ passed }) => passed)
    ) {
      return reviewDraft(host, {
        ...current,
        round: current.round + 1,
        qualityError: `请先验收当前${analysisName}稿，全部通过后才能签收。`,
      });
    }

    const outputs = await options.publishDocument(ctx, host, suggestion, report.result);
    if (!outputs) {
      return reviewDraft(host, {
        ...current,
        round: current.round + 1,
        qualityError:
          kind === 'requirement.doc'
            ? '验收结果缺少来自当前正文的目标、预期结果或范围，请重试。'
            : '验收结果缺少来自当前正文的技术方案结构，请重试。',
      });
    }
    const proof = await publish(host, 'quality-proof', proofKind, {
      ...report,
      document: outputs.document[0],
    });
    return deliver(ctx, host, `${analysisName}验收通过，负责人已签收`, {
      outputs: { ...outputs, quality: [proof] },
    });
  }

  return {
    mode: 'resumable',
    validate: () => [],
    async run(ctx, host) {
      return runDraft(ctx, host, {
        ...(await options.readStart(ctx, host, gated)),
        round: 0,
        canRevise: host.jobs?.has(AUTHORING_DRAFT) ?? false,
      });
    },

    async resume(ctx, checkpoint, event, host) {
      const { formId, jobId, ...current } = await read(
        host,
        checkpoint,
        requirementAnalysisCheckpointSchema
      );
      if (jobId) {
        assertEvent(event, 'job', jobId);
        const result = authoringResultSchema.parse(event.value);
        if (current.qualityReviewPending) return finishQualityReview(ctx, host, current, result);
        if (result.kind === 'runner-error') {
          if (result.code === REQUIREMENT_ANALYSIS_FINISHED)
            return finishClarification(host, { ...current, round: current.round + 1 }, true);
          if (result.code === REQUIREMENT_ANALYSIS_INTERRUPTED)
            return reviewDraft(host, {
              ...current,
              round: current.round + 1,
              draftError: result.message,
            });
          if (
            result.code === 'SCOPE_DENIED' &&
            !current.suggestion &&
            !current.pendingFeedback &&
            !current.pendingClarification &&
            !current.clarificationQuestions?.length &&
            !current.answers?.length
          )
            return fail(result);
          return reviewDraft(host, {
            ...current,
            draftError: result.message,
            draftFailure: { id: jobId, ...(result.code && { code: result.code }) },
          });
        }
        const validOrigin = kind === 'requirement.doc' || result.origin === undefined;
        const clarification =
          validOrigin && requirementAnalysisClarificationSchema.safeParse(result.value);
        if (clarification && clarification.success) {
          return reviewDraft(host, {
            ...current,
            clarificationQuestions: clarification.data.questions,
            draftError: undefined,
            draftFailure: undefined,
          });
        }
        const draft = validOrigin ? options.parseDraft(result.value) : undefined;
        if (!draft) {
          return reviewDraft(host, {
            ...current,
            draftError: `Agent 未返回有效的${analysisName} Markdown 草稿。`,
            draftFailure: { id: jobId, code: 'INVALID_OUTCOME' },
          });
        }
        await publish(host, key + '-draft-output-' + current.round, draftKind, draft);
        return reviewDraft(host, {
          ...current,
          suggestion: draft,
          sourceMaterialDraft: result.origin === 'source-material' ? true : undefined,
          clarificationQuestions: draft.questions,
          pendingFeedback: undefined,
          pendingClarification: undefined,
          manualDraft: undefined,
          draftError: undefined,
          draftFailure: undefined,
        });
      }

      assertEvent(event, 'form', formId ?? '');
      const input = requirementAnalysisFormSchema.parse(event.value);
      if (input.kind === 'review-quality')
        return startQualityReview(ctx, host, current, input.markdown);
      if (input.kind === 'sign-quality') return signQualityReview(ctx, host, current);
      const questions = current.clarificationQuestions ?? [];
      const next = {
        ...current,
        round: current.round + 1,
        draftError: undefined,
        draftFailure: undefined,
      };
      const failure = { draftError: current.draftError, draftFailure: current.draftFailure };
      if (current.qualityGate && input.kind === 'submit') {
        return reviewDraft(host, {
          ...next,
          ...failure,
          qualityError: `请先通过${analysisName}质量门禁再签收。`,
        });
      }
      if (current.qualityGate && 'successCriteria' in input && input.successCriteria) {
        return reviewDraft(host, {
          ...next,
          ...failure,
          qualityError: `此版本不接受单独提交验收标准，请修改${analysisName}正文。`,
        });
      }
      if (input.kind === 'finish') {
        if (current.pendingFeedback) return reviewDraft(host, { ...next, ...failure });
        return finishClarification(host, next, false);
      }
      const editedMarkdown = 'markdown' in input ? input.markdown : undefined;
      const withEditedSuggestion =
        editedMarkdown !== undefined && current.suggestion
          ? { ...current.suggestion, markdown: editedMarkdown }
          : current.suggestion;
      if (input.kind === 'save') {
        const prior = current.suggestion;
        if (!prior) {
          return reviewDraft(host, {
            ...next,
            draftError: `当前还没有可修改的${analysisName}草稿。`,
          });
        }
        if (
          input.successCriteria &&
          (questions.length > 0 || hasUnappliedRequirementClarifications(current))
        ) {
          return reviewDraft(host, { ...next, draftError: '请先完成当前轮次的关键澄清。' });
        }
        const criteria = 'successCriteria' in prior ? prior.successCriteria : undefined;
        const revisedCriteria = input.successCriteria ?? criteria;
        const suggestion = { ...prior, markdown: input.markdown };
        if ('successCriteria' in suggestion && revisedCriteria) {
          suggestion.successCriteria = revisedCriteria;
        }
        const changed =
          input.markdown !== prior.markdown ||
          (criteria &&
            revisedCriteria &&
            (revisedCriteria.length !== criteria.length ||
              revisedCriteria.some((item, index) => item !== criteria[index])));
        if (changed) {
          await publish(host, key + '-draft-output-' + next.round, draftKind, suggestion);
        }
        return reviewDraft(host, {
          ...next,
          suggestion,
          ...failure,
          ...(changed && { qualityReview: undefined, qualityError: undefined }),
        });
      }
      if (input.kind === 'retry') {
        if (
          current.canRevise &&
          !current.clarificationEnded &&
          current.draftError &&
          questions.length === 0
        )
          return runDraft(ctx, host, { ...next, suggestion: withEditedSuggestion });
        return reviewDraft(host, { ...next, ...failure });
      }
      if (input.kind === 'clarify') {
        if (
          current.canRevise &&
          !current.clarificationEnded &&
          questions.length > 0 &&
          questions.length === input.answers.length
        ) {
          if (input.markdown !== undefined && !current.suggestion) {
            return reviewDraft(host, {
              ...next,
              draftError: `当前还没有可修改的${analysisName}草稿。`,
            });
          }
          const answers = new Map(
            current.answers?.map(({ question, answer }) => [question, answer])
          );
          questions.forEach((question, index) =>
            answers.set(requirementAnalysisQuestionText(question), input.answers[index])
          );
          if (answers.size <= 128) {
            return runDraft(ctx, host, {
              ...next,
              suggestion: withEditedSuggestion,
              answers: Array.from(answers, ([question, answer]) => ({ question, answer })),
              pendingClarification: true,
              clarificationQuestions: undefined,
            });
          }
          return reviewDraft(host, {
            ...next,
            draftError: '澄清记录已达到本轮上限，请停止本轮后合并背景和结论再分析。',
          });
        }
        return reviewDraft(host, { ...next, draftError: '请逐项回答当前显示的问题。' });
      }
      if (questions.length > 0) {
        return reviewDraft(host, { ...next, draftError: '请先完成当前轮次的关键澄清。' });
      }
      if (input.kind === 'revise') {
        if (!current.canRevise || (!current.suggestion && current.clarificationEnded))
          return reviewDraft(host, next);
        if (current.suggestion ? !canReviseRequirementDraft(current) : current.pendingFeedback)
          return reviewDraft(host, { ...next, ...failure });
        if (!withEditedSuggestion && (input.markdown !== undefined || input.successCriteria)) {
          return reviewDraft(host, {
            ...next,
            draftError: `当前还没有可修改的${analysisName}草稿。`,
          });
        }
        const suggestion =
          withEditedSuggestion && 'successCriteria' in withEditedSuggestion && input.successCriteria
            ? { ...withEditedSuggestion, successCriteria: input.successCriteria }
            : withEditedSuggestion;
        return runDraft(ctx, host, {
          ...next,
          suggestion,
          clarificationEnded: undefined,
          feedback: input.feedback,
          pendingFeedback: true,
        });
      }
      if (hasUnappliedRequirementClarifications(current)) {
        return reviewDraft(host, {
          ...next,
          ...failure,
          draftError: current.draftError ?? '请先重新生成草稿，将已提交的澄清信息纳入正文。',
        });
      }

      if (options.submitLegacy)
        return options.submitLegacy({ ctx, host, current, next, input, reviewDraft });
      return reviewDraft(host, {
        ...next,
        qualityError: `请先通过${analysisName}质量门禁再签收。`,
      });
    },
  };
}
