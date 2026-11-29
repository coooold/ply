import { AUTHORING_DRAFT } from '../../../api/plugins/capabilities';
import {
  assertEvent,
  assertScope,
  binding,
  deliver,
  fail,
  publish,
  read,
  waitForm,
  waitJob,
} from '../../../api/plugins/handler-support';
import type { AttemptContext, GrantedHost, Json, NodeHandler } from '../../../api/plugins/protocol';
import {
  REQUIREMENT_ANALYSIS_DRAFT_KIND,
  REQUIREMENT_ANALYSIS_FINISHED,
  REQUIREMENT_ANALYSIS_FORM_KIND,
  REQUIREMENT_ANALYSIS_INTERRUPTED,
  authoringResultSchema,
  hasUnappliedRequirementClarifications,
  requirementAnalysisCheckpointSchema,
  requirementAnalysisClarificationSchema,
  requirementAnalysisConfigSchema,
  requirementAnalysisDraftSchema,
  requirementAnalysisFormSchema,
  requirementAnalysisQuestionText,
  requirementBriefSchema,
  requirementDocumentSchema,
  type RequirementAnalysisCheckpoint,
} from '../../../api/plugins/schemas';
import { defaultRequirementTemplateIssue } from './analysis-template';
import { requirementAnalysisHarness } from './manifest';

type Checkpoint = Omit<RequirementAnalysisCheckpoint, 'formId' | 'jobId'>;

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
  };
}

function finishClarification(host: GrantedHost, state: Checkpoint, stoppedJob: boolean) {
  const suggestion = state.suggestion;
  // Before a successful new draft, answers to critical questions are not yet
  // reflected in the document. Ending cannot turn them into accepted changes.
  if (
    !suggestion?.successCriteria.length ||
    state.clarificationQuestions?.length ||
    state.pendingClarification ||
    hasUnappliedRequirementClarifications({ ...state, pendingFeedback: undefined }) ||
    (state.documentInstructions === requirementAnalysisHarness &&
      defaultRequirementTemplateIssue(suggestion.markdown))
  ) {
    return reviewDraft(host, {
      ...state,
      draftError: !suggestion
        ? '尚未生成完整需求稿，请重新生成后再结束澄清。'
        : '请完成关键澄清并保留完整需求稿后再结束。',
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
  const { round, suggestion, clarificationQuestions, draftError } = state;
  const reason = clarificationQuestions?.length
    ? '请回答关键的需求澄清问题'
    : hasUnappliedRequirementClarifications(state)
      ? '已记录澄清信息，请重新生成草稿后再验收'
      : suggestion
        ? '请核对需求草稿后开始验收'
        : draftError
          ? '需求草稿生成失败'
          : '需求分析 Agent 不可用，请人工填写需求草稿';
  return waitForm(
    host,
    'requirements-review-' + round,
    REQUIREMENT_ANALYSIS_FORM_KIND,
    reason,
    checkpointPayload(state),
    REQUIREMENT_ANALYSIS_FORM_KIND + ':' + round
  );
}

function runDraft(ctx: AttemptContext, host: GrantedHost, state: Checkpoint) {
  if (!state.canRevise) return reviewDraft(host, state);
  const { researchMcpTools } = requirementAnalysisConfigSchema.parse(ctx.config);
  const continuing =
    state.round > 0 && (state.suggestion || state.feedback || state.answers?.length);
  return waitJob(
    host,
    'requirements-draft-' + state.round,
    AUTHORING_DRAFT,
    continuing ? '正在继续分析需求' : '正在读取资料并解析需求',
    {
      kind: 'requirement.doc',
      inputs: ctx.inputs,
      documentInstructions: state.documentInstructions,
      requirementAnalysis: {
        ...(state.suggestion === undefined ? {} : { previous: state.suggestion }),
        ...(state.sourceMaterialDraft ? { sourceMaterialDraft: true } : {}),
        ...(state.feedback === undefined ? {} : { feedback: state.feedback }),
        ...(state.answers === undefined ? {} : { answers: state.answers }),
        ...(researchMcpTools === undefined ? {} : { researchMcpTools }),
      },
    },
    checkpointPayload({ ...state, draftError: undefined, draftFailure: undefined })
  );
}

export const requirementAnalysisHandler: NodeHandler = {
  mode: 'resumable',
  validate: () => [],

  async run(ctx, host) {
    const brief = await read(host, binding(ctx, 'brief'), requirementBriefSchema);
    assertScope(
      ctx,
      brief.repositories.map(({ repositoryId }) => repositoryId)
    );
    const { documentInstructions } = requirementAnalysisConfigSchema.parse(ctx.config);
    const prior = ctx.revision
      ? requirementAnalysisDraftSchema.safeParse(
          await read(host, ctx.revision.previous, requirementDocumentSchema)
        )
      : undefined;
    // The engine grants only this node's previous immutable publication, never current shared state.
    return runDraft(ctx, host, {
      documentInstructions: documentInstructions ?? requirementAnalysisHarness,
      round: 0,
      canRevise: host.jobs?.has(AUTHORING_DRAFT) ?? false,
      suggestion: prior?.data,
      feedback: ctx.revision?.reason,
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
      const clarification = requirementAnalysisClarificationSchema.safeParse(result.value);
      if (clarification.success) {
        return reviewDraft(host, {
          ...current,
          clarificationQuestions: clarification.data.questions,
          draftError: undefined,
          draftFailure: undefined,
        });
      }
      const draft = requirementAnalysisDraftSchema.safeParse(result.value);
      if (!draft.success) {
        return reviewDraft(host, {
          ...current,
          draftError: 'Agent 未返回有效的需求 Markdown 草稿。',
          draftFailure: { id: jobId, code: 'INVALID_OUTCOME' },
        });
      }
      await publish(
        host,
        'requirements-draft-output-' + current.round,
        REQUIREMENT_ANALYSIS_DRAFT_KIND,
        draft.data
      );
      return reviewDraft(host, {
        ...current,
        suggestion: draft.data,
        sourceMaterialDraft: result.origin === 'source-material' ? true : undefined,
        clarificationQuestions: draft.data.questions,
        pendingFeedback: undefined,
        pendingClarification: undefined,
        manualDraft: undefined,
        draftError: undefined,
        draftFailure: undefined,
      });
    }

    assertEvent(event, 'form', formId ?? '');
    const input = requirementAnalysisFormSchema.parse(event.value);
    const questions = current.clarificationQuestions ?? [];
    const next = {
      ...current,
      round: current.round + 1,
      draftError: undefined,
      draftFailure: undefined,
    };
    const failure = { draftError: current.draftError, draftFailure: current.draftFailure };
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
        return reviewDraft(host, { ...next, draftError: '当前还没有可修改的需求草稿。' });
      }
      if (
        input.successCriteria &&
        (questions.length > 0 || hasUnappliedRequirementClarifications(current))
      ) {
        return reviewDraft(host, { ...next, draftError: '请先完成当前轮次的关键澄清。' });
      }
      const criteria = input.successCriteria ?? prior.successCriteria;
      const suggestion = { ...prior, markdown: input.markdown, successCriteria: criteria };
      if (
        input.markdown !== prior.markdown ||
        criteria.length !== prior.successCriteria.length ||
        criteria.some((item, index) => item !== prior.successCriteria[index])
      ) {
        await publish(
          host,
          'requirements-draft-output-' + next.round,
          REQUIREMENT_ANALYSIS_DRAFT_KIND,
          suggestion
        );
      }
      return reviewDraft(host, {
        ...next,
        suggestion,
        ...failure,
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
          return reviewDraft(host, { ...next, draftError: '当前还没有可修改的需求草稿。' });
        }
        const answers = new Map(current.answers?.map(({ question, answer }) => [question, answer]));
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
      if (!current.canRevise || current.clarificationEnded) return reviewDraft(host, next);
      if (current.pendingFeedback) return reviewDraft(host, { ...next, ...failure });
      if (!withEditedSuggestion && (input.markdown !== undefined || input.successCriteria)) {
        return reviewDraft(host, { ...next, draftError: '当前还没有可修改的需求草稿。' });
      }
      const suggestion =
        withEditedSuggestion && input.successCriteria
          ? { ...withEditedSuggestion, successCriteria: input.successCriteria }
          : withEditedSuggestion;
      return runDraft(ctx, host, {
        ...next,
        suggestion,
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

    let document = current.suggestion;
    if ('markdown' in input) {
      if (document) {
        const answered = new Set(current.answers?.map(({ question }) => question));
        document = {
          ...document,
          successCriteria: input.successCriteria,
          questions: document.questions.filter(
            (question) => !answered.has(requirementAnalysisQuestionText(question))
          ),
          markdown: input.markdown,
        };
      } else {
        const brief = await read(host, binding(ctx, 'brief'), requirementBriefSchema);
        document = {
          title: brief.title,
          goals: [brief.goal],
          successCriteria: input.successCriteria,
          outOfScope: [],
          questions: [],
          markdown: input.markdown,
        };
      }
    } else if (current.sourceMaterialDraft) {
      return reviewDraft(host, { ...next, draftError: '请核对资料稿正文并填写验收标准。' });
    }
    if (!document) {
      return reviewDraft(host, { ...next, draftError: '还没有可提交的需求文档。' });
    }
    if (document.successCriteria.length === 0) {
      return reviewDraft(host, { ...next, draftError: '请补齐可核对的验收标准后再提交。' });
    }
    if (current.documentInstructions === requirementAnalysisHarness) {
      const issue = defaultRequirementTemplateIssue(document.markdown);
      if (issue) {
        return reviewDraft(host, {
          ...next,
          suggestion: document,
          ...('markdown' in input && { manualDraft: true }),
          draftError: issue,
        });
      }
    }
    const ref = await publish(host, 'document', 'requirement.doc', {
      ...document,
      questions: document.questions.map(requirementAnalysisQuestionText),
    });
    return deliver(ctx, host, '需求文档已提交，等待负责人验收', { outputs: { document: [ref] } });
  },
};
