import { describe, expect, it } from 'vitest';
import { createBuiltinRegistry, createDefaultTemplate } from '../../../api/plugins/builtins';
import { AUTHORING_DRAFT } from '../../../api/plugins/capabilities';
import { validateInitialTemplate } from '../../../api/plugins/graph';
import {
  schemaRef,
  type AttemptContext,
  type GrantedHost,
  type Json,
  type Outcome,
  type Ref,
} from '../../../api/plugins/protocol';
import {
  TECHNICAL_ANALYSIS_FORM_KIND,
  TECHNICAL_QUALITY_PROOF_KIND,
  requirementAnalysisCheckpointSchema,
} from '../../../api/plugins/schemas';
import { technicalDesignQualityHandler } from './analysis-handler';

const requirements = {
  title: '取消订单',
  goals: ['未支付订单可以取消'],
  successCriteria: ['订单状态更新为已取消'],
  outOfScope: ['不处理退款'],
  questions: [],
};
const question = {
  question: '重复取消时如何返回？',
  options: ['返回已取消状态', '提示重复取消'],
};
const markdown = '# 取消订单方案\n\n- api/src/orders：重复取消时返回已取消状态。';
const revisedMarkdown = markdown + '\n- 接口 ID cancel：返回 200 及已取消状态。';
const modules = [
  { repositoryId: 'api', path: 'src/orders', description: '重复取消时返回已取消状态。' },
];
const interfaces = [{ id: 'cancel', title: '取消订单', contract: '返回 200 及已取消状态。' }];
const rules = ['明确模块改动', '明确接口契约'];

function fixture() {
  const registry = createBuiltinRegistry();
  const handler = technicalDesignQualityHandler;
  const input: Ref = { ...schemaRef('requirement.doc'), id: 'signed-requirements', revision: '1' };
  const values = new Map<string, Json>([[input.id, requirements]]);
  const requests = new Map<string, Json>();
  const ctx: AttemptContext = {
    requirementId: 'requirement',
    attemptId: 'attempt-one',
    nodeId: 'technical-design',
    config: { documentInstructions: '先核对需求', qualityGate: rules.join('\n') },
    repositoryIds: ['api'],
    inputs: { requirements: [input] },
    signal: new AbortController().signal,
  };
  const host: GrantedHost = {
    jobs: {
      has: ({ id }) => id === AUTHORING_DRAFT.id,
      async startOrGet(key, service, value) {
        expect(requests.has(key)).toBe(false);
        requests.set(key, registry.parseServiceRequest(service.id, value, service.major));
        return { id: key };
      },
    },
    artifact: {
      async read(ref) {
        const value = values.get(ref.id);
        if (value === undefined) throw new Error('缺少制品 ' + ref.id);
        return value;
      },
      async publish(key, schema, value) {
        expect(values.has(key)).toBe(false);
        values.set(key, registry.parse(schema, value));
        return { ...schema, id: key, revision: '1' };
      },
    },
  };
  function waiting(outcome: Outcome) {
    if (outcome.kind !== 'waiting') throw new Error('应等待作业或表单');
    return outcome;
  }
  function resume(prior: Outcome, value: Json) {
    const { checkpoint, request } = waiting(prior);
    return handler.resume(
      ctx,
      checkpoint,
      { kind: request.kind, id: request.id, eventId: request.id, value },
      host
    );
  }
  function checkpoint(prior: Outcome) {
    return requirementAnalysisCheckpointSchema.parse(values.get(waiting(prior).checkpoint.id));
  }
  function lastRequest(prior: Outcome) {
    return requests.get(waiting(prior).request.id);
  }
  return { start: () => handler.run(ctx, host), waiting, resume, checkpoint, lastRequest, values };
}

const passed = {
  summary: '技术方案清楚说明改动和接口。',
  technical: { summary: '取消订单方案', modules, interfaces },
  checks: [
    { ruleIndex: 0, passed: true, score: 100, evidence: '重复取消时返回已取消状态。' },
    { ruleIndex: 1, passed: true, score: 95, evidence: '返回 200 及已取消状态。' },
  ],
};

describe('技术方案 v2 文档流程', () => {
  it('先澄清，逐条验收最新稿，签收时发布技术文档、对应接口和门禁凭证', async () => {
    const { start, resume, waiting, checkpoint, lastRequest, values } = fixture();
    const first = await start();
    expect(lastRequest(first)).toMatchObject({
      kind: 'technical.doc',
      documentInstructions: '先核对需求',
      technicalAnalysis: {},
    });
    const clarify = await resume(first, {
      kind: 'draft',
      value: { kind: 'technical', markdown, questions: [question] },
    });
    expect(waiting(clarify).request).toMatchObject({
      kind: 'form',
      schema: schemaRef(TECHNICAL_ANALYSIS_FORM_KIND),
    });
    const premature = await resume(clarify, { kind: 'review-quality', markdown });
    expect(checkpoint(premature).qualityError).toContain('先完成关键澄清');
    const refine = await resume(premature, {
      kind: 'clarify',
      markdown,
      answers: ['返回已取消状态'],
    });
    expect(lastRequest(refine)).toMatchObject({
      kind: 'technical.doc',
      technicalAnalysis: {
        previous: { kind: 'technical', markdown, questions: [question] },
        answers: [{ question: question.question, answer: '返回已取消状态' }],
      },
    });
    const draft = await resume(refine, {
      kind: 'draft',
      value: { kind: 'technical', markdown, questions: [] },
    });
    const review = await resume(draft, { kind: 'review-quality', markdown: revisedMarkdown });
    expect(lastRequest(review)).toMatchObject({
      kind: 'technical.doc',
      requirementQualityReview: { rules, markdown: revisedMarkdown },
    });
    const sign = await resume(review, { kind: 'draft', value: passed });
    expect(checkpoint(sign).qualityReview?.result).toEqual(passed);

    const newest = revisedMarkdown + '\n- 回滚：禁用新入口。';
    const edited = await resume(sign, { kind: 'save', markdown: newest });
    expect(checkpoint(edited).qualityReview).toBeUndefined();
    const blocked = await resume(edited, { kind: 'sign-quality' });
    expect(checkpoint(blocked).qualityError).toContain('全部通过后才能签收');
    expect(values.has('document')).toBe(false);

    const rerun = await resume(blocked, { kind: 'review-quality', markdown: newest });
    const finalSign = await resume(rerun, { kind: 'draft', value: passed });
    const delivery = await resume(finalSign, { kind: 'sign-quality' });
    expect(delivery).toMatchObject({
      kind: 'delivered',
      check: 'pass',
      outputs: {
        document: [{ kind: 'technical.doc', id: 'document' }],
        interfaces: [{ kind: 'technical.interfaces', id: 'interfaces' }],
        quality: [{ kind: TECHNICAL_QUALITY_PROOF_KIND, id: 'quality-proof' }],
      },
    });
    expect(values.get('document')).toEqual({
      ...passed.technical,
      markdown: newest,
      questions: [],
    });
    expect(values.get('interfaces')).toEqual({ interfaces });
    expect(values.get('quality-proof')).toMatchObject({
      rules,
      result: passed,
      document: { kind: 'technical.doc', id: 'document', revision: '1' },
    });
  });

  it.each<[string, Json]>([
    [
      '未通过',
      {
        summary: '缺少接口契约。',
        checks: [
          passed.checks[0],
          {
            ruleIndex: 1,
            passed: false,
            score: 35,
            evidence: '未给出错误响应。',
            suggestion: '定义重复请求响应。',
          },
        ],
      },
    ],
    [
      '仓库越权',
      {
        ...passed,
        technical: { ...passed.technical, modules: [{ ...modules[0], repositoryId: 'other' }] },
      },
    ],
    [
      '接口 ID 重复',
      {
        ...passed,
        technical: { ...passed.technical, interfaces: [...interfaces, ...interfaces] },
      },
    ],
  ])('签收拒绝%s的技术文档', async (_name, result) => {
    const { start, resume, checkpoint, values } = fixture();
    const draft = await resume(await start(), {
      kind: 'draft',
      value: { kind: 'technical', markdown: revisedMarkdown, questions: [] },
    });
    const review = await resume(draft, { kind: 'review-quality', markdown: revisedMarkdown });
    const sign = await resume(review, { kind: 'draft', value: result });
    expect(checkpoint(await resume(sign, { kind: 'sign-quality' })).qualityError).toContain(
      '全部通过后才能签收'
    );
    expect(values.has('document')).toBe(false);
    expect(values.has('interfaces')).toBe(false);
  });

  it('新版模板要求测试和开发计划等签收，旧版仍可锁定', () => {
    const registry = createBuiltinRegistry();
    const current = createDefaultTemplate();
    expect(current.nodes[1].version).toBe('2.0.0');
    expect(validateInitialTemplate(registry, current).nodes[2].deps).toContainEqual({
      nodeId: 'technical-design',
      gate: 'accepted',
    });
    for (const index of [2, 3]) {
      const unsafe = structuredClone(current);
      unsafe.nodes[index].deps = unsafe.nodes[index].deps.filter(
        ({ nodeId }) => nodeId !== 'technical-design'
      );
      expect(() => validateInitialTemplate(registry, unsafe)).toThrow('须经负责人签收');
    }
    const prior = createDefaultTemplate('independent', { technicalDesignVersion: '1.0.0' });
    expect(validateInitialTemplate(registry, prior).nodes[1].version).toBe('1.0.0');
    expect(prior.nodes[2].deps).not.toContainEqual({
      nodeId: 'technical-design',
      gate: 'accepted',
    });
  });
});
