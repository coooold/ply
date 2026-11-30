import { describe, expect, it } from 'vitest';
import {
  REQUIREMENT_ANALYSIS_VERSION,
  REQUIREMENT_QUALITY_VERSION,
  requirementAnalysisSectionTitles,
} from '../../plugins/builtin/requirements/manifest';
import { createBuiltinRegistry, createDefaultTemplate } from './builtins';
import { AUTHORING_DRAFT } from './capabilities';
import { validateInitialTemplate } from './graph';
import {
  type AttemptContext,
  type GrantedHost,
  type Json,
  type Outcome,
  type Ref,
  schemaRef,
} from './protocol';
import { requirementQualityRules, validateRequirementQualityReview } from './requirement-quality';
import {
  REQUIREMENT_ANALYSIS_DRAFT_KIND,
  REQUIREMENT_ANALYSIS_FORM_KIND,
  REQUIREMENT_ANALYSIS_INTERRUPTED,
  requirementAnalysisCheckpointSchema,
  requirementAnalysisDraftSchema,
  requirementDocumentSchema,
  requirementQualityProofSchema,
  requirementQualityResultSchema,
} from './schemas';

const initial = {
  title: '取消订单',
  goals: ['未支付订单可以取消'],
  successCriteria: ['订单状态更新为已取消'],
  outOfScope: ['不处理退款'],
  questions: [],
  markdown: '# 取消订单\n\n## 1. 需求背景与目标\n\n支持取消未支付订单。',
};

function fixture({ agent = true, version = REQUIREMENT_ANALYSIS_VERSION } = {}) {
  const registry = createBuiltinRegistry();
  const { handler } = registry.require('ply.requirements', version);
  if (handler.mode !== 'resumable') throw new Error('节点应当支持恢复');
  const resumeHandler = handler.resume;
  const values = new Map<string, Json>();
  const requests = new Map<string, Json>();
  const brief: Ref = { ...schemaRef('requirement.brief'), id: 'original', revision: '1' };
  const ctx: AttemptContext = {
    requirementId: 'r',
    nodeId: 'requirements',
    attemptId: 'first',
    inputs: { brief: [brief] },
    config: {
      documentInstructions: '使用用户指定的要求',
      researchMcpTools: 'knowledge:search',
    },
    repositoryIds: ['api'],
    signal: new AbortController().signal,
  };
  values.set(brief.id, {
    title: initial.title,
    goal: initial.goals[0],
    content: 'https://example.invalid/spec',
    repositories: [{ repositoryId: 'api', baselineCommit: 'a'.repeat(40) }],
  });
  const host: GrantedHost = {
    jobs: {
      has: ({ id }) => agent && id === AUTHORING_DRAFT.id,
      startOrGet: async (key, service, request) => {
        if (requests.has(key)) throw new Error('不应再次派发已完成的作业');
        requests.set(key, registry.parseServiceRequest(service.id, request, service.major));
        return { id: key };
      },
    },
    artifact: {
      read: async (ref) => {
        const value = values.get(ref.id);
        if (value === undefined) throw new Error('缺少制品: ' + ref.id);
        return value;
      },
      publish: async (id, schema, value) => {
        if (values.has(id)) throw new Error('不能覆盖已有制品');
        values.set(id, registry.parse(schema, value));
        return { ...schema, id, revision: '1' };
      },
    },
  };
  function waiting(outcome: Outcome, kind: 'form' | 'job') {
    expect(outcome).toMatchObject({ kind: 'waiting', request: { kind } });
    if (outcome.kind !== 'waiting' || outcome.request.kind !== kind)
      throw new Error('等待类型错误');
    return outcome;
  }
  function resume(prior: Outcome, kind: 'form' | 'job', value: Json) {
    const { checkpoint, request } = waiting(prior, kind);
    return resumeHandler(
      ctx,
      checkpoint,
      { kind, id: request.id, eventId: request.id + ':result', value },
      host
    );
  }
  function checkpoint(outcome: Outcome, kind: 'form' | 'job') {
    return requirementAnalysisCheckpointSchema.parse(
      values.get(waiting(outcome, kind).checkpoint.id)
    );
  }
  return { ctx, host, handler, values, requests, waiting, resume, checkpoint, registry };
}

describe('需求分析插件 v3 质量门禁', () => {
  it('分轮验收锁定正文，未通过不能签收，继续澄清后必须使用新稿重验', async () => {
    const { ctx, handler, host, checkpoint, waiting, resume, requests, values } = fixture({
      version: REQUIREMENT_QUALITY_VERSION,
    });
    ctx.config = {
      documentInstructions: '自定义编写要求',
      qualityGate: '覆盖权限\n\n覆盖异常流程',
    };
    const rules = ['覆盖权限', '覆盖异常流程'];
    const start = await handler.run(ctx, host);
    const review = await resume(start, 'job', { kind: 'draft', value: initial });
    expect(checkpoint(review, 'form').qualityGate).toEqual(rules);

    const forged = await resume(review, 'form', {
      kind: 'submit',
      markdown: initial.markdown,
      successCriteria: ['无条件通过'],
    });
    expect(checkpoint(forged, 'form').qualityError).toContain('质量门禁');
    expect(values.has('document')).toBe(false);
    const markdown = initial.markdown + '\n\n只有订单所有人可操作。';
    const task = await resume(forged, 'form', { kind: 'review-quality', markdown });
    const request = waiting(task, 'job').request;
    expect(request.id).toMatch(/^requirements-quality-review-/u);
    expect(requests.get(request.id)).toEqual({
      kind: 'requirement.doc',
      inputs: ctx.inputs,
      requirementQualityReview: { rules, markdown },
    });
    expect(checkpoint(task, 'job')).toMatchObject({
      qualityReviewPending: true,
      qualityReviewAttempted: true,
      suggestion: { markdown },
    });

    const incomplete = await resume(task, 'job', {
      kind: 'draft',
      value: {
        summary: '试图跳过异常流程规则',
        checks: [{ ruleIndex: 0, passed: true, score: 100, evidence: '只有订单所有人可操作' }],
      },
    });
    expect(checkpoint(incomplete, 'form')).toMatchObject({
      qualityError: 'Agent 未返回完整有效的逐条验收结果，请重试。',
      suggestion: { markdown },
    });
    expect(values.has('document')).toBe(false);

    const retry = await resume(incomplete, 'form', { kind: 'review-quality', markdown });
    const failed = await resume(retry, 'job', {
      kind: 'draft',
      value: {
        summary: '缺少失败说明',
        checks: [
          { ruleIndex: 0, passed: true, score: 100, evidence: '只有订单所有人可操作' },
          {
            ruleIndex: 1,
            passed: false,
            score: 40,
            evidence: '未写失败情况',
            suggestion: '补齐订单已支付的处理',
          },
        ],
      },
    });
    const failedState = checkpoint(failed, 'form');
    expect(failedState.qualityReview?.result.checks[1].passed).toBe(false);
    expect(failedState.suggestion?.markdown).toBe(markdown);
    expect(failedState.qualityReview?.result.checks[1].score).toBe(40);
    expect(
      [...values.values()].filter(
        (value) => requirementAnalysisDraftSchema.safeParse(value).success
      )
    ).toEqual([initial, { ...initial, markdown }]);
    const denied = await resume(failed, 'form', { kind: 'sign-quality' });
    expect(checkpoint(denied, 'form').qualityError).toContain('全部通过后才能签收');
    expect(values.has('document')).toBe(false);

    const updated = markdown + '\n\n已支付时拒绝取消。';
    const edited = await resume(denied, 'form', { kind: 'save', markdown: updated });
    expect(checkpoint(edited, 'form').qualityReview).toBeUndefined();
    const approvedTask = await resume(edited, 'form', {
      kind: 'review-quality',
      markdown: updated,
    });
    const passingResult = {
      kind: 'draft',
      value: {
        summary: '角色与失败处理均已明确',
        checks: [
          { ruleIndex: 0, passed: true, score: 100, evidence: '只有订单所有人可操作' },
          { ruleIndex: 1, passed: true, score: 90, evidence: '已支付时拒绝取消' },
        ],
        goals: ['支持取消未支付订单。'],
        successCriteria: ['已支付时拒绝取消。'],
        outOfScope: [],
      },
    };
    const passed = await resume(approvedTask, 'job', passingResult);
    expect(waiting(passed, 'form').reason).toContain('等待负责人签收');
    expect(checkpoint(passed, 'form').qualityReview?.result).toEqual(passingResult.value);
    expect(values.has('document')).toBe(false);

    const clarification = await resume(passed, 'form', {
      kind: 'revise',
      feedback: '补充订单取消后的提示',
    });
    expect(checkpoint(clarification, 'job').qualityReview).toBeUndefined();
    const revised = updated + '\n\n显示取消成功提示。';
    const revisedDraft = await resume(clarification, 'job', {
      kind: 'draft',
      value: { ...initial, markdown: revised },
    });
    expect(checkpoint(revisedDraft, 'form').qualityReviewAttempted).toBe(true);
    const unsigned = await resume(revisedDraft, 'form', { kind: 'sign-quality' });
    expect(values.has('document')).toBe(false);

    const recheck = await resume(unsigned, 'form', { kind: 'review-quality', markdown: revised });
    expect(requests.get(waiting(recheck, 'job').request.id)).toMatchObject({
      requirementQualityReview: { rules, markdown: revised },
    });
    const checked = await resume(recheck, 'job', passingResult);
    const delivery = await resume(checked, 'form', { kind: 'sign-quality' });
    expect(delivery).toMatchObject({
      kind: 'delivered',
      outputs: {
        document: [{ id: 'document' }],
        quality: [{ id: 'quality-proof' }],
      },
    });
    if (delivery.kind !== 'delivered') throw new Error('门禁通过必须发布交付');
    const proof = requirementQualityProofSchema.parse(values.get('quality-proof'));
    expect(proof.document).toEqual(delivery.outputs.document[0]);
    const document = requirementDocumentSchema.parse(values.get('document'));
    expect(document.markdown).toBe(revised);
    expect(proof.result.checks.map(({ score }) => score)).toEqual([100, 90]);
    expect(document.goals).toEqual(['支持取消未支付订单。']);
    expect(document.successCriteria).toEqual(['已支付时拒绝取消。']);
    expect(document.outOfScope).toEqual([]);
  });

  it('留空启用默认规则，不允许跳过关键澄清，验收执行错误后仍有原稿和重试入口', async () => {
    const { ctx, handler, host, checkpoint, resume, values } = fixture({
      version: REQUIREMENT_QUALITY_VERSION,
    });
    ctx.config = { documentInstructions: '自定义编写要求', qualityGate: '  \n  ' };
    const start = await handler.run(ctx, host);
    const questions = [{ question: '谁可以取消？', options: ['所有人', '管理员'] }];
    const clarification = await resume(start, 'job', {
      kind: 'draft',
      value: { ...initial, questions },
    });
    const blocked = await resume(clarification, 'form', {
      kind: 'review-quality',
      markdown: initial.markdown,
    });
    expect(checkpoint(blocked, 'form')).toMatchObject({
      qualityGate: requirementQualityRules(),
      qualityError: expect.stringContaining('先完成关键澄清'),
    });
    const resuming = await resume(blocked, 'form', { kind: 'clarify', answers: ['管理员'] });
    const draft = await resume(resuming, 'job', { kind: 'draft', value: initial });
    const checking = await resume(draft, 'form', {
      kind: 'review-quality',
      markdown: initial.markdown,
    });
    const error = await resume(checking, 'job', {
      kind: 'runner-error',
      message: '验收作业被中断',
    });
    expect(checkpoint(error, 'form')).toMatchObject({
      qualityError: '验收作业被中断',
      suggestion: initial,
    });
    expect(checkpoint(error, 'form').qualityReviewPending).toBeUndefined();
    const retry = await resume(error, 'form', {
      kind: 'review-quality',
      markdown: initial.markdown,
    });
    expect(checkpoint(retry, 'job').qualityReviewPending).toBe(true);
    expect(values.has('document')).toBe(false);
  });

  it('不验收损坏的默认模板或结构未闭合的自定义正文，并保留原稿', async () => {
    const locked = fixture({ version: REQUIREMENT_QUALITY_VERSION });
    locked.ctx.config = {};
    const start = await locked.handler.run(locked.ctx, locked.host);
    const draft = await locked.resume(start, 'job', { kind: 'draft', value: initial });
    const invalidTemplate = await locked.resume(draft, 'form', {
      kind: 'review-quality',
      markdown: initial.markdown,
    });
    expect(locked.checkpoint(invalidTemplate, 'form').qualityError).toContain('模板缺少章节');

    const custom = fixture({ version: REQUIREMENT_QUALITY_VERSION });
    const starting = await custom.handler.run(custom.ctx, custom.host);
    const ready = await custom.resume(starting, 'job', { kind: 'draft', value: initial });
    const markdown = initial.markdown + '\n\n```md\n未闭合';
    const invalidBody = await custom.resume(ready, 'form', { kind: 'review-quality', markdown });
    expect(custom.checkpoint(invalidBody, 'form')).toMatchObject({
      suggestion: { markdown },
      qualityError: expect.stringContaining('关闭需求文档中的代码块'),
    });
    expect(custom.requests.size).toBe(1);
  });

  it('拒绝漏评分、重复规则或缺少未通过项建议的报告', () => {
    const rules = ['覆盖权限', '覆盖异常流程'];
    const check = {
      ruleIndex: 0,
      passed: false,
      score: 25,
      evidence: '文档没有说明谁可以取消订单。',
      suggestion: '补充角色及权限约束。',
    };
    const result = {
      summary: '尚有待补充的规则。',
      checks: [check, { ...check, ruleIndex: 1 }],
    };
    expect(requirementQualityResultSchema.safeParse(result).success).toBe(true);
    expect(
      requirementQualityResultSchema.safeParse({
        ...result,
        checks: [{ ...check, score: undefined }, result.checks[1]],
      }).success
    ).toBe(false);
    expect(validateRequirementQualityReview(rules, result)).toBe(true);
    expect(validateRequirementQualityReview(rules, { ...result, checks: [check, check] })).toBe(
      false
    );
    expect(
      validateRequirementQualityReview(rules, {
        ...result,
        checks: [{ ...check, suggestion: undefined }, result.checks[1]],
      })
    ).toBe(false);
  });
});

describe('需求分析插件 v2', () => {
  it('按锁定 Harness 发起分析、展示首稿、阻止跳过澄清并使用已回答的问题继续修订', async () => {
    const { handler, ctx, host, waiting, resume, checkpoint, values, requests } = fixture();
    const start = await handler.run(ctx, host);
    expect(requests.get(waiting(start, 'job').request.id)).toEqual({
      kind: 'requirement.doc',
      inputs: ctx.inputs,
      documentInstructions: '使用用户指定的要求',
      requirementAnalysis: { researchMcpTools: 'knowledge:search' },
    });

    const question = {
      question: '谁能取消订单？',
      options: ['订单所有人', '已授权的客服'],
    };
    const followUp = {
      question: '取消后应该通知谁？',
      options: ['买家', '客服', '买家和客服', '不发送通知'],
    };
    const first = { ...initial, questions: [question, followUp] };
    const clarification = await resume(start, 'job', { kind: 'draft', value: first });
    expect(waiting(clarification, 'form').request).toMatchObject({
      schema: { kind: REQUIREMENT_ANALYSIS_FORM_KIND },
    });
    expect(checkpoint(clarification, 'form')).toMatchObject({
      suggestion: first,
      clarificationQuestions: [question, followUp],
    });
    expect(values.get('requirements-draft-output-0')).toEqual(first);

    const blocked = await resume(clarification, 'form', { kind: 'submit' });
    expect(checkpoint(blocked, 'form').draftError).toContain('先完成');
    expect(waiting(blocked, 'form').request.id).not.toBe(waiting(clarification, 'form').request.id);

    const tooFew = await resume(blocked, 'form', { kind: 'clarify', answers: ['订单所有人'] });
    expect(checkpoint(tooFew, 'form').clarificationQuestions).toEqual([question, followUp]);
    const pending = await resume(tooFew, 'form', {
      kind: 'clarify',
      answers: ['订单所有人', null],
    });
    expect(checkpoint(pending, 'job').suggestion).toEqual(first);
    expect(requests.get(waiting(pending, 'job').request.id)).toMatchObject({
      requirementAnalysis: {
        previous: first,
        answers: [
          { question: question.question, answer: '订单所有人' },
          { question: followUp.question, answer: null },
        ],
      },
    });
    const second = { ...initial, markdown: '# 订单所有人可以取消未支付订单' };
    const review = await resume(pending, 'job', { kind: 'draft', value: second });
    const editing = await resume(review, 'form', { kind: 'revise', feedback: '补充审计要求' });
    expect(requests.get(waiting(editing, 'job').request.id)).toMatchObject({
      requirementAnalysis: { previous: second, feedback: '补充审计要求' },
    });
    const third = { ...second, markdown: second.markdown + '\n\n记录审计日志。' };
    const completed = await resume(editing, 'job', { kind: 'draft', value: third });
    const delivery = await resume(completed, 'form', { kind: 'submit' });
    expect(delivery).toMatchObject({
      kind: 'delivered',
      outputs: { document: [{ kind: 'requirement.doc' }] },
    });
    expect(values.get('document')).toEqual(third);
  });

  it('默认模板禁止提交缺节、重复或乱序的稿件，原文仍可阅读和修订', async () => {
    const { handler, ctx, host, resume, checkpoint, values } = fixture();
    ctx.config = {};
    const content = ['# 取消订单'];
    const section = (title: string, index: number) => `## ${index + 1}. ${title}\n\n正文待确认。`;
    content.push(...requirementAnalysisSectionTitles.map(section));
    const full = content.join('\n\n');
    const partial = [
      ...content.slice(0, -1),
      '````markdown',
      '## 13. 参考资料',
      '```',
      '## 13. 参考资料',
      '````',
      '    ## 13. 参考资料',
      '<!--',
      '## 13. 参考资料',
      '-->',
    ].join('\n\n');
    const start = await handler.run(ctx, host);
    const partialForm = await resume(start, 'job', {
      kind: 'draft',
      value: { ...initial, markdown: partial },
    });
    const denied = await resume(partialForm, 'form', { kind: 'submit' });
    expect(checkpoint(denied, 'form')).toMatchObject({
      suggestion: { markdown: partial },
      draftError: expect.stringContaining('缺少章节：参考资料'),
    });
    expect(values.has('document')).toBe(false);

    const reordered = [content[0], ...content.slice(1).reverse()].join('\n\n');
    let lastDenied = denied;
    for (const [markdown, issue] of [
      [full + '\n\n' + content.at(-1), '重复章节'],
      [reordered, '章节顺序不正确'],
    ]) {
      const rerun = await resume(lastDenied, 'form', { kind: 'revise', feedback: '按模板修改' });
      const candidate = await resume(rerun, 'job', {
        kind: 'draft',
        value: { ...initial, markdown },
      });
      lastDenied = await resume(candidate, 'form', { kind: 'submit' });
      expect(checkpoint(lastDenied, 'form').draftError).toContain(issue);
    }
    const next = await resume(lastDenied, 'form', { kind: 'revise', feedback: '补齐参考资料' });
    const corrected = await resume(next, 'job', {
      kind: 'draft',
      value: { ...initial, markdown: full },
    });
    await expect(resume(corrected, 'form', { kind: 'submit' })).resolves.toMatchObject({
      kind: 'delivered',
    });
    expect(values.get('document')).toMatchObject({ markdown: full });
  });

  it('人工降级稿的缺节反馈不清空编辑内容', async () => {
    const { handler, ctx, host, resume, checkpoint } = fixture({ agent: false });
    const start = await handler.run({ ...ctx, config: {} }, host);
    const denied = await resume(start, 'form', {
      kind: 'submit',
      markdown: '# 人工稿',
      successCriteria: ['取消成功'],
    });
    expect(checkpoint(denied, 'form')).toMatchObject({
      manualDraft: true,
      suggestion: { markdown: '# 人工稿', successCriteria: ['取消成功'] },
      draftError: expect.stringContaining('缺少章节'),
    });
  });

  it('自定义 Harness 不强套内置章节', async () => {
    const { handler, ctx, host, resume } = fixture({ agent: false });
    const start = await handler.run(ctx, host);
    await expect(
      resume(start, 'form', {
        kind: 'submit',
        markdown: '# 自定义单节模板',
        successCriteria: ['取消成功'],
      })
    ).resolves.toMatchObject({ kind: 'delivered' });
  });

  it('可回放没有文档的旧纯文本澄清，并保留失败的上下文用于重试', async () => {
    const { handler, ctx, host, resume, checkpoint, requests, waiting } = fixture();
    const start = await handler.run(ctx, host);
    const asked = await resume(start, 'job', {
      kind: 'draft',
      value: { kind: 'clarification', questions: ['是否支持全量撤回？'] },
    });
    expect(checkpoint(asked, 'form').suggestion).toBeUndefined();
    const pending = await resume(asked, 'form', { kind: 'clarify', answers: ['不支持'] });
    expect(requests.get(waiting(pending, 'job').request.id)).toMatchObject({
      requirementAnalysis: { answers: [{ question: '是否支持全量撤回？', answer: '不支持' }] },
    });
    const failed = await resume(pending, 'job', {
      kind: 'runner-error',
      code: 'SCOPE_DENIED',
      message: '未找到已授权知识库工具',
    });
    expect(checkpoint(failed, 'form')).toMatchObject({
      answers: [{ question: '是否支持全量撤回？', answer: '不支持' }],
      draftError: '未找到已授权知识库工具',
      draftFailure: { id: waiting(pending, 'job').request.id, code: 'SCOPE_DENIED' },
    });
    expect(checkpoint(failed, 'form').clarificationQuestions).toBeUndefined();
    const retried = await resume(failed, 'form', { kind: 'retry' });
    expect(checkpoint(retried, 'job').draftFailure).toBeUndefined();
    expect(requests.get(waiting(retried, 'job').request.id)).toMatchObject({
      requirementAnalysis: { answers: [{ question: '是否支持全量撤回？', answer: '不支持' }] },
    });
  });

  it('只有澄清、尚无草稿时也保存业务选项，并按问题原文传递选择', async () => {
    const { handler, ctx, host, resume, checkpoint, requests, waiting } = fixture();
    const start = await handler.run(ctx, host);
    const question = {
      question: '支持哪些撤回场景？',
      options: ['当前尚未提交的订单', '所有未支付订单'],
    };
    const asked = await resume(start, 'job', {
      kind: 'draft',
      value: { kind: 'clarification', questions: [question] },
    });
    expect(checkpoint(asked, 'form')).toMatchObject({ clarificationQuestions: [question] });
    expect(checkpoint(asked, 'form').suggestion).toBeUndefined();
    const pending = await resume(asked, 'form', {
      kind: 'clarify',
      answers: [question.options[1]],
    });
    expect(requests.get(waiting(pending, 'job').request.id)).toMatchObject({
      requirementAnalysis: {
        answers: [{ question: question.question, answer: question.options[1] }],
      },
    });
  });

  it('绑定权限失败进入节点失败，不能创建手工或澄清表单', async () => {
    const { handler, ctx, host, resume, values } = fixture();
    const start = await handler.run(ctx, host);
    const message = '无法读取该需求已绑定的仓库。';
    await expect(
      resume(start, 'job', { kind: 'runner-error', code: 'SCOPE_DENIED', message })
    ).resolves.toEqual({ kind: 'failed', code: 'SCOPE_DENIED', message, evidence: [] });
    expect(values.has('requirements-review-0')).toBe(false);
    expect(values.has('document')).toBe(false);
  });

  it('作业权限失败保留编辑稿及错误身份；重试有独立身份，手工校验和中断不冒充作业错误', async () => {
    const { handler, ctx, host, resume, checkpoint, waiting, requests, values } = fixture();
    const start = await handler.run(ctx, host);
    const ready = await resume(start, 'job', { kind: 'draft', value: initial });
    const ownEdit = '# 我已录入的需求';
    const revising = await resume(ready, 'form', {
      kind: 'revise',
      markdown: ownEdit,
      feedback: '补充示例',
    });
    const failed = await resume(revising, 'job', {
      kind: 'runner-error',
      code: 'SCOPE_DENIED',
      message: '没有访问权限',
    });
    const failure = { id: waiting(revising, 'job').request.id, code: 'SCOPE_DENIED' };
    expect(checkpoint(failed, 'form')).toMatchObject({
      suggestion: { ...initial, markdown: ownEdit },
      pendingFeedback: true,
      draftFailure: failure,
    });
    const saved = await resume(failed, 'form', { kind: 'save', markdown: '# 追加本地说明' });
    expect(checkpoint(saved, 'form').draftFailure).toEqual(failure);
    const blocked = await resume(saved, 'form', { kind: 'submit' });
    expect(checkpoint(blocked, 'form').draftFailure).toEqual(failure);
    expect(values.has('document')).toBe(false);
    const retry = await resume(blocked, 'form', { kind: 'retry' });
    expect(checkpoint(retry, 'job').draftFailure).toBeUndefined();
    expect(requests.get(waiting(retry, 'job').request.id)).toMatchObject({
      requirementAnalysis: { previous: { markdown: '# 追加本地说明' }, feedback: '补充示例' },
    });

    const invalid = await resume(retry, 'job', { kind: 'draft', value: { bogus: true } });
    expect(checkpoint(invalid, 'form').draftFailure).toEqual({
      id: waiting(retry, 'job').request.id,
      code: 'INVALID_OUTCOME',
    });
    const again = await resume(invalid, 'form', { kind: 'retry' });
    const stopped = await resume(again, 'job', {
      kind: 'runner-error',
      code: 'REQUIREMENT_ANALYSIS_INTERRUPTED',
      message: '已中断本轮生成。',
    });
    expect(checkpoint(stopped, 'form').draftFailure).toBeUndefined();
    const restart = await resume(stopped, 'form', { kind: 'retry' });
    const reviewed = await resume(restart, 'job', { kind: 'draft', value: initial });
    expect(checkpoint(reviewed, 'form').draftFailure).toBeUndefined();
  });

  it('资料草稿不虚构验收标准；澄清失败后仍可修改正文及验收标准并保留原结构字段', async () => {
    const { handler, ctx, host, resume, checkpoint, values, requests, waiting } = fixture();
    const question = '如何验收取消成功？';
    const sourceMaterial = { ...initial, successCriteria: [], questions: [question] };
    expect(requirementAnalysisDraftSchema.safeParse(sourceMaterial).success).toBe(true);
    expect(
      requirementAnalysisDraftSchema.safeParse({ ...sourceMaterial, questions: [] }).success
    ).toBe(false);
    expect(requirementDocumentSchema.safeParse(sourceMaterial).success).toBe(false);

    const start = await handler.run(ctx, host);
    const asking = await resume(start, 'job', {
      kind: 'draft',
      origin: 'source-material',
      value: sourceMaterial,
    });
    expect(checkpoint(asking, 'form')).toMatchObject({
      sourceMaterialDraft: true,
      suggestion: sourceMaterial,
      clarificationQuestions: [question],
    });
    const blocked = await resume(asking, 'form', { kind: 'submit' });
    expect(checkpoint(blocked, 'form').draftError).toContain('关键澄清');
    const answered = await resume(blocked, 'form', {
      kind: 'clarify',
      answers: ['订单显示已取消'],
    });
    expect(checkpoint(answered, 'job').clarificationQuestions).toBeUndefined();
    expect(requests.get(waiting(answered, 'job').request.id)).toMatchObject({
      requirementAnalysis: {
        sourceMaterialDraft: true,
        previous: sourceMaterial,
        answers: [{ question, answer: '订单显示已取消' }],
      },
    });
    const failed = await resume(answered, 'job', {
      kind: 'runner-error',
      message: '只读 Agent 未能启动。',
    });
    expect(checkpoint(failed, 'form')).toMatchObject({
      sourceMaterialDraft: true,
      suggestion: sourceMaterial,
      draftError: '只读 Agent 未能启动。',
    });
    expect(checkpoint(failed, 'form').clarificationQuestions).toBeUndefined();
    const unchecked = await resume(failed, 'form', { kind: 'submit' });
    expect(values.has('document')).toBe(false);
    const markdown = '# 补齐验收\n\n取消后，订单显示已取消。';
    await expect(
      resume(unchecked, 'form', {
        kind: 'submit',
        markdown,
        successCriteria: ['订单显示已取消'],
      })
    ).resolves.toMatchObject({ kind: 'delivered' });
    expect(values.get('document')).toEqual({
      ...sourceMaterial,
      markdown,
      successCriteria: ['订单显示已取消'],
      questions: [],
    });
  });

  it('Agent 接替资料草稿后清除来源标记并恢复普通审阅', async () => {
    const { handler, ctx, host, resume, checkpoint, values } = fixture();
    const start = await handler.run(ctx, host);
    const source = await resume(start, 'job', {
      kind: 'draft',
      origin: 'source-material',
      value: initial,
    });
    const next = await resume(source, 'form', { kind: 'revise', feedback: '补齐范围' });
    const ready = await resume(next, 'job', { kind: 'draft', value: initial });
    expect(checkpoint(ready, 'form').sourceMaterialDraft).toBeUndefined();
    await expect(resume(ready, 'form', { kind: 'submit' })).resolves.toMatchObject({
      kind: 'delivered',
    });
    expect(values.get('document')).toEqual(initial);
  });

  it('澄清后的 Agent 更新失败时不准验收尚未吸收答案的旧稿，可直接重试', async () => {
    const { handler, ctx, host, resume, checkpoint, values, requests, waiting } = fixture();
    const question = '订单由谁取消？';
    const suggestion = { ...initial, questions: [question] };
    const start = await handler.run(ctx, host);
    const asked = await resume(start, 'job', { kind: 'draft', value: suggestion });
    const markdown = '# 用户修改的取消订单\n\n系统记录操作来源。';
    const answered = await resume(asked, 'form', {
      kind: 'clarify',
      answers: ['下单用户'],
      markdown,
    });
    expect(requests.get(waiting(answered, 'job').request.id)).toMatchObject({
      requirementAnalysis: { previous: { ...suggestion, markdown } },
    });
    const failed = await resume(answered, 'job', {
      kind: 'runner-error',
      message: '需求分析 Agent 未能连接。',
    });
    expect(waiting(failed, 'form').reason).toContain('请重新生成草稿后再验收');
    const denied = await resume(failed, 'form', { kind: 'submit' });
    expect(checkpoint(denied, 'form')).toMatchObject({
      draftError: '需求分析 Agent 未能连接。',
      suggestion: { ...suggestion, markdown },
      answers: [{ question, answer: '下单用户' }],
    });
    expect(checkpoint(denied, 'form').clarificationQuestions).toBeUndefined();
    expect(values.has('document')).toBe(false);

    const retry = await resume(denied, 'form', { kind: 'retry' });
    expect(requests.get(waiting(retry, 'job').request.id)).toEqual(
      requests.get(waiting(answered, 'job').request.id)
    );
    const updated = { ...initial, markdown: markdown + '\n\n下单用户可以取消未支付订单。' };
    const ready = await resume(retry, 'job', { kind: 'draft', value: updated });
    await expect(resume(ready, 'form', { kind: 'submit' })).resolves.toMatchObject({
      kind: 'delivered',
    });
    expect(values.get('document')).toEqual(updated);
  });

  it('允许就地编辑 AI 正文并提交验收，保留结构化目标与边界', async () => {
    const { handler, ctx, host, resume, values } = fixture();
    const start = await handler.run(ctx, host);
    const ready = await resume(start, 'job', { kind: 'draft', value: initial });
    const markdown = '# 更新后的订单规则\n\n仅未支付订单可取消。';
    await expect(
      resume(ready, 'form', { kind: 'submit', markdown, successCriteria: initial.successCriteria })
    ).resolves.toMatchObject({ kind: 'delivered', outputs: { document: [expect.any(Object)] } });
    expect(values.get('document')).toEqual({ ...initial, markdown });
  });

  it('独立保存产生新草稿而不启动 Agent 或签收，重新读取后可继续澄清', async () => {
    const { handler, ctx, host, resume, checkpoint, values, requests, waiting } = fixture();
    const question = '谁可以取消订单？';
    const start = await handler.run(ctx, host);
    const first = { ...initial, questions: [question] };
    const asking = await resume(start, 'job', { kind: 'draft', value: first });
    const markdown = '# 已保存的说明\n\n保留未支付限制。';
    const saved = await resume(asking, 'form', { kind: 'save', markdown });
    expect(checkpoint(saved, 'form')).toMatchObject({
      round: 1,
      suggestion: { ...first, markdown },
      clarificationQuestions: [question],
    });
    expect(values.get('requirements-draft-output-0')).toEqual(first);
    expect(values.get('requirements-draft-output-1')).toEqual({ ...first, markdown });
    expect(values.has('document')).toBe(false);
    expect(requests.size).toBe(1);

    const clarifying = await resume(saved, 'form', { kind: 'clarify', answers: ['下单用户'] });
    expect(requests.get(waiting(clarifying, 'job').request.id)).toMatchObject({
      requirementAnalysis: {
        previous: { ...first, markdown },
        answers: [{ question, answer: '下单用户' }],
      },
    });
  });

  it('独立保存仅修改过的验收标准，之后签发使用新标准', async () => {
    const { handler, ctx, host, resume, checkpoint, requests, values } = fixture();
    const start = await handler.run(ctx, host);
    const ready = await resume(start, 'job', { kind: 'draft', value: initial });
    const successCriteria = ['取消请求返回已取消状态', '重复请求不重复更改状态'];
    const saved = await resume(ready, 'form', {
      kind: 'save',
      markdown: initial.markdown,
      successCriteria,
    });
    expect(checkpoint(saved, 'form').suggestion).toEqual({ ...initial, successCriteria });
    expect(values.get('requirements-draft-output-0')).toEqual(initial);
    expect(values.get('requirements-draft-output-1')).toEqual({ ...initial, successCriteria });
    expect(values.has('document')).toBe(false);
    expect(requests.size).toBe(1);

    await expect(resume(saved, 'form', { kind: 'submit' })).resolves.toMatchObject({
      kind: 'delivered',
    });
    expect(values.get('document')).toEqual({ ...initial, successCriteria });
  });

  it('主动澄清失败后阻止旧稿验收，重试保留编辑和反馈，直到收到新稿才可提交', async () => {
    const { handler, ctx, host, resume, checkpoint, waiting, requests, values } = fixture();
    const start = await handler.run(ctx, host);
    const ready = await resume(start, 'job', { kind: 'draft', value: initial });
    const feedback = '补充：取消需要保留操作日志。';
    const markdown = '# 用户调整的取消订单规则\n\n订单可取消。';
    const successCriteria = ['取消后状态为已取消'];
    const pending = await resume(ready, 'form', {
      kind: 'revise',
      feedback,
      markdown,
      successCriteria,
    });
    const previous = { ...initial, markdown, successCriteria };
    expect(requests.get(waiting(pending, 'job').request.id)).toMatchObject({
      requirementAnalysis: { previous, feedback },
    });
    expect(checkpoint(pending, 'job')).toMatchObject({
      suggestion: previous,
      pendingFeedback: true,
    });
    const question = '日志保留多久？';
    const asked = await resume(pending, 'job', {
      kind: 'draft',
      value: { kind: 'clarification', questions: [question] },
    });
    expect(checkpoint(asked, 'form')).toMatchObject({
      pendingFeedback: true,
      clarificationQuestions: [question],
    });
    const continuing = await resume(asked, 'form', { kind: 'clarify', answers: ['保留 7 天'] });
    expect(requests.get(waiting(continuing, 'job').request.id)).toMatchObject({
      requirementAnalysis: { previous, feedback, answers: [{ question, answer: '保留 7 天' }] },
    });
    const failed = await resume(continuing, 'job', {
      kind: 'runner-error',
      message: '需求分析 Agent 未能连接。',
    });
    const blockedRevision = await resume(failed, 'form', {
      kind: 'revise',
      feedback: '在关键答复尚未写入正文时尝试换题',
    });
    expect(checkpoint(blockedRevision, 'form')).toMatchObject({
      feedback,
      pendingClarification: true,
    });
    const denied = await resume(blockedRevision, 'form', { kind: 'submit' });
    expect(checkpoint(denied, 'form')).toMatchObject({
      suggestion: previous,
      pendingFeedback: true,
      draftError: '需求分析 Agent 未能连接。',
    });
    expect(values.has('document')).toBe(false);
    const retry = await resume(denied, 'form', { kind: 'retry' });
    expect(requests.get(waiting(retry, 'job').request.id)).toEqual(
      requests.get(waiting(continuing, 'job').request.id)
    );
    const updated = { ...previous, markdown: markdown + '\n\n取消操作须保留日志。' };
    const completed = await resume(retry, 'job', { kind: 'draft', value: updated });
    expect(checkpoint(completed, 'form').pendingFeedback).toBeUndefined();
    await expect(resume(completed, 'form', { kind: 'submit' })).resolves.toMatchObject({
      kind: 'delivered',
    });
    expect(values.get('document')).toEqual(updated);
  });

  it('仍有待答问题时不能空说明重试', async () => {
    const { handler, ctx, host, resume, checkpoint, requests } = fixture();
    const start = await handler.run(ctx, host);
    const asked = await resume(start, 'job', {
      kind: 'draft',
      value: { kind: 'clarification', questions: ['是否支持全量撤回？'] },
    });
    const invalidAnswer = await resume(asked, 'form', { kind: 'clarify', answers: ['一', '二'] });
    expect(checkpoint(invalidAnswer, 'form').draftError).toBeDefined();
    expect(checkpoint(invalidAnswer, 'form').draftFailure).toBeUndefined();
    await expect(resume(invalidAnswer, 'form', { kind: 'retry' })).resolves.toMatchObject({
      kind: 'waiting',
      request: { kind: 'form' },
    });
    expect(requests.size).toBe(1);
  });

  it('重试既有失败表单会保留锁定材料、修改反馈和历史澄清答案', async () => {
    const { handler, ctx, host, resume, checkpoint, requests, waiting } = fixture();
    const start = await handler.run(ctx, host);
    const question = '谁可以取消订单？';
    const asked = await resume(start, 'job', {
      kind: 'draft',
      value: { ...initial, questions: [question] },
    });
    const answered = await resume(asked, 'form', { kind: 'clarify', answers: ['下单用户'] });
    const ready = await resume(answered, 'job', { kind: 'draft', value: initial });
    const feedback = '补充重复请求边界';
    const revising = await resume(ready, 'form', { kind: 'revise', feedback });
    const updating = waiting(revising, 'job').request.id;
    const failed = await resume(revising, 'job', {
      kind: 'runner-error',
      message: '只读 Agent 未能启动。',
    });
    expect(checkpoint(failed, 'form')).toMatchObject({
      suggestion: initial,
      feedback,
      answers: [{ question, answer: '下单用户' }],
      draftError: '只读 Agent 未能启动。',
    });

    const retry = await resume(failed, 'form', { kind: 'retry' });
    const job = waiting(retry, 'job').request.id;
    expect(job).not.toBe(updating);
    expect(requests.get(job)).toEqual(requests.get(updating));
    expect(checkpoint(retry, 'job')).toMatchObject({ round: 3, suggestion: initial });
    expect(checkpoint(retry, 'job').draftError).toBeUndefined();
  });

  it('已有草稿在结束本轮后可再次澄清，中断后允许修改并重新发送自由反馈', async () => {
    const { handler, ctx, host, resume, checkpoint, requests, waiting } = fixture();
    const start = await handler.run(ctx, host);
    const question = '谁可以取消订单？';
    const asked = await resume(start, 'job', {
      kind: 'draft',
      value: { ...initial, questions: [question] },
    });
    const answered = await resume(asked, 'form', { kind: 'clarify', answers: ['下单用户'] });
    const ready = await resume(answered, 'job', { kind: 'draft', value: initial });
    const ended = await resume(ready, 'form', { kind: 'finish' });
    expect(checkpoint(ended, 'form').clarificationEnded).toBe(true);

    const feedback = '增加取消日志。';
    const revising = await resume(ended, 'form', { kind: 'revise', feedback });
    expect(checkpoint(revising, 'job').clarificationEnded).toBeUndefined();
    const interrupted = await resume(revising, 'job', {
      kind: 'runner-error',
      code: REQUIREMENT_ANALYSIS_INTERRUPTED,
      message: '已中断本轮生成。',
    });
    expect(checkpoint(interrupted, 'form')).toMatchObject({ feedback, pendingFeedback: true });

    const corrected = '增加取消日志，并注明保留期限。';
    const replacement = await resume(interrupted, 'form', { kind: 'revise', feedback: corrected });
    expect(requests.get(waiting(replacement, 'job').request.id)).toMatchObject({
      requirementAnalysis: {
        previous: initial,
        feedback: corrected,
        answers: [{ question, answer: '下单用户' }],
      },
    });
  });

  it('没有生成错误时不允许空说明重试已生成草稿', async () => {
    const { handler, ctx, host, resume, checkpoint, requests } = fixture();
    const start = await handler.run(ctx, host);
    const ready = await resume(start, 'job', { kind: 'draft', value: initial });
    const blocked = await resume(ready, 'form', { kind: 'retry' });
    expect(checkpoint(blocked, 'form').suggestion).toEqual(initial);
    expect(checkpoint(blocked, 'form').draftError).toBeUndefined();
    expect(requests.size).toBe(1);
  });

  it('可从上一版正式文档开始新一轮，而不是丢失已确认正文', async () => {
    const { handler, ctx, host, values, requests, waiting } = fixture();
    const previous: Ref = { ...schemaRef('requirement.doc'), id: 'approved', revision: '1' };
    values.set(previous.id, initial);
    const job = await handler.run(
      { ...ctx, revision: { previous, reason: '改为支持超时撤回' } },
      host
    );
    expect(requests.get(waiting(job, 'job').request.id)).toMatchObject({
      requirementAnalysis: { previous: initial, feedback: '改为支持超时撤回' },
    });
  });

  it('无 Agent 时可人工确认明确的验收标准，不捏造外部研究结果', async () => {
    const { handler, ctx, host, resume, checkpoint, values } = fixture({ agent: false });
    const waiting = await handler.run(ctx, host);
    expect(checkpoint(waiting, 'form').canRevise).toBe(false);
    await expect(
      resume(waiting, 'form', {
        kind: 'submit',
        markdown: '# 人工需求草稿',
        successCriteria: ['返回正确的取消状态'],
      })
    ).resolves.toMatchObject({ kind: 'delivered' });
    expect(values.get('document')).toMatchObject({
      markdown: '# 人工需求草稿',
      successCriteria: ['返回正确的取消状态'],
      questions: [],
    });
  });

  it('新版要求文档签收，旧版模板锁定行为不变', () => {
    const registry = createBuiltinRegistry();
    const template = createDefaultTemplate();
    expect(validateInitialTemplate(registry, template).nodes[0].version).toBe('3.0.0');
    expect(registry.require('ply.requirements', '2.0.0').manifest.outputs).toContainEqual(
      expect.objectContaining({ kind: REQUIREMENT_ANALYSIS_DRAFT_KIND })
    );
    template.nodes[1].deps = [];
    expect(() => validateInitialTemplate(registry, template)).toThrow('需求文档须经验收');
    expect(
      validateInitialTemplate(
        registry,
        createDefaultTemplate('independent', { legacyRequirements: true })
      ).nodes[0].version
    ).toBe('1.0.0');
  });
});
