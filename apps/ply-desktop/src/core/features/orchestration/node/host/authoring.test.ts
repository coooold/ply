import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PluginError, schemaRef, type Json } from '../../api/plugins/protocol';
import {
  requirementAnalysisHarness,
  requirementAnalysisSectionTitles,
} from '../../plugins/builtin/requirements/manifest';
import type { HostRequest } from '../engine/engine';
import { ReadOnlyAgentClarification } from '../requirement-analysis-agent';
import { createWorkbenchDraftRunner } from './authoring';
import { workspaceGit } from './git';

const paths: string[] = [];
afterEach(async () => {
  await Promise.all(paths.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

async function seedRepository(repositoryId: string) {
  const path = await mkdtemp(join(tmpdir(), 'ply-authoring-test-'));
  paths.push(path);
  const git = workspaceGit(path);
  await git(['init', '--initial-branch=main']);
  await git(['config', 'user.email', 'fixture@example.invalid']);
  await git(['config', 'user.name', 'Fixture']);
  await writeFile(join(path, 'orders.txt'), 'baseline\n');
  await git(['add', 'orders.txt']);
  await git(['commit', '-m', 'fixture base']);
  const baselineCommit = await git(['rev-parse', 'HEAD']);
  return { path, git, repositoryId, projectId: 'project-' + repositoryId, baselineCommit };
}

const bundleRef = { ...schemaRef('candidate.set'), id: 'bundle', revision: 'A3+W1' };
const planRef = { ...schemaRef('development.plan'), id: 'plan', revision: 'v1' };
const briefRef = { ...schemaRef('requirement.brief'), id: 'brief', revision: 'v1' };
const requestOf = (options: {
  kind: 'candidate.review.form' | 'requirement.doc';
  inputs: HostRequest['context']['inputs'];
  read: HostRequest['read'];
  repositoryIds: string[];
}): HostRequest => ({
  key: 'draft',
  service: 'authoring.draft',
  context: {
    requirementId: 'requirement',
    attemptId: 'attempt',
    nodeId: 'node',
    repositoryIds: options.repositoryIds,
    config: {},
    inputs: options.inputs,
    signal: new AbortController().signal,
  },
  request: { kind: options.kind, inputs: options.inputs },
  read: options.read,
});

function defaultRequirementDraft() {
  const repository = {
    repositoryId: 'api',
    projectId: 'project',
    baselineCommit: '1'.repeat(40),
    path: '/not-used',
  };
  const runReadOnly = vi.fn<Parameters<typeof createWorkbenchDraftRunner>[0]['runReadOnly']>();
  const run = createWorkbenchDraftRunner({
    runReadOnly,
    resolveRepository: () => repository,
  });
  const request = requestOf({
    kind: 'requirement.doc',
    inputs: { brief: [briefRef] },
    repositoryIds: ['api'],
    read: vi.fn<HostRequest['read']>(async () => ({
      title: '退款',
      goal: '支持退款',
      content: '成员可从退款页提交申请。\npassword=private-fixture',
      repositories: [{ repositoryId: 'api', baselineCommit: repository.baselineCommit }],
    })),
  });
  request.request = {
    kind: 'requirement.doc',
    inputs: request.context.inputs,
    documentInstructions: requirementAnalysisHarness,
    requirementAnalysis: { researchMcpTools: 'docs:search' },
  };

  const completeSections = requirementAnalysisSectionTitles.map((title, index) => {
    const body =
      title === '业务流程'
        ? '```mermaid\ngraph LR\n发起 --> 审核\n```'
        : title === '参考资料'
          ? '<https://example.invalid/requirements>'
          : `退款规则 ${index + 1} 待确认。`;
    return `## ${index + 1}. ${title}\n\n${body}`;
  });
  const draft = {
    title: '退款',
    goals: ['支持退款'],
    successCriteria: ['退款页可提交申请'],
    outOfScope: [],
    questions: ['谁可以审核退款？'],
    markdown: ['# 退款', ...completeSections].join('\n\n'),
  };
  return { run, runReadOnly, request, completeSections, draft };
}

describe('只读需求草案宿主', () => {
  it('只读取固定双仓候选，不读更新后的 HEAD 和脏工作区', async () => {
    const api = await seedRepository('api');
    const web = await seedRepository('web');
    await writeFile(join(api.path, 'orders.txt'), 'cancelled version A3\n');
    await writeFile(join(api.path, 'unreviewable.bin'), Buffer.from([0, 1, 9]));
    await api.git(['add', '--all']);
    await api.git(['commit', '-m', 'candidate A3']);

    await writeFile(join(web.path, 'orders.txt'), 'button version W1\n');
    await web.git(['commit', '-am', 'candidate W1']);

    const candidates = await Promise.all(
      [api, web].map(async (repo) => ({
        repositoryId: repo.repositoryId,
        commit: await repo.git(['rev-parse', 'HEAD']),
      }))
    );
    await writeFile(join(api.path, 'orders.txt'), 'LATER_HEAD_NOT_REVIEWED\n');
    await api.git(['commit', '-am', 'unapproved later main']);
    await writeFile(join(web.path, 'orders.txt'), 'DIRTY_WORKTREE_NOT_REVIEWED\n');

    const runReadOnly = vi.fn(async (prompt: string) => {
      expect(prompt).toContain('cancelled version A3');
      expect(prompt).toContain('button version W1');
      expect(prompt).toContain(candidates[0].commit);
      expect(prompt).toContain(candidates[1].commit);
      expect(prompt).not.toContain('LATER_HEAD_NOT_REVIEWED');
      expect(prompt).not.toContain('DIRTY_WORKTREE_NOT_REVIEWED');
      expect(prompt).not.toContain(api.path);
      expect(prompt).not.toContain(web.path);
      return JSON.stringify({
        summary: '候选报告',
        findings: [{ severity: 'note', message: '扩展取消测试', taskIds: ['audit', 'invented'] }],
      });
    });
    const read = vi.fn<HostRequest['read']>(async (ref): Promise<Json> => {
      if (ref.id === bundleRef.id) return { candidates };
      return {
        milestones: [
          {
            id: 'cancel',
            title: '取消',
            goal: '取消',
            acceptance: ['可重复取消'],
            tasks: [{ id: 'audit', repositoryId: 'api', goal: '审计', modulePaths: ['.'] }],
          },
        ],
      };
    });
    const run = createWorkbenchDraftRunner({
      runReadOnly,
      resolveRepository: (_, id) => [api, web].find((repo) => repo.repositoryId === id) ?? null,
    });
    const request = requestOf({
      kind: 'candidate.review.form',
      inputs: { bundle: [bundleRef], plan: [planRef] },
      repositoryIds: ['api', 'web'],
      read,
    });

    await expect(run(request, new AbortController().signal)).resolves.toMatchObject({
      kind: 'draft',
      value: {
        summary: '候选报告',
        findings: [
          { severity: 'blocker', message: expect.stringContaining('二进制') },
          { severity: 'note', taskIds: ['audit'] },
        ],
      },
    });
    expect(read).toHaveBeenCalledTimes(2);
    expect(runReadOnly).toHaveBeenCalledOnce();
  });

  it('参数替换或候选越界时不派发，不按标题或当前分支猜候选', async () => {
    const runReadOnly = vi.fn();
    const repository = {
      repositoryId: 'api',
      projectId: 'project',
      baselineCommit: '1'.repeat(40),
      path: '/not-used',
    };
    const run = createWorkbenchDraftRunner({
      runReadOnly,
      resolveRepository: () => repository,
    });
    const read = vi.fn<HostRequest['read']>(async () => ({
      candidates: [{ repositoryId: 'outside', commit: '2'.repeat(40) }],
    }));
    const request = requestOf({
      kind: 'candidate.review.form',
      inputs: { bundle: [bundleRef] },
      repositoryIds: ['api'],
      read,
    });
    const signal = new AbortController().signal;
    await expect(
      run({ ...request, request: { kind: 'candidate.review.form', inputs: {} } }, signal)
    ).rejects.toMatchObject({ code: 'SCOPE_DENIED' });
    expect(read).not.toHaveBeenCalled();
    await expect(run(request, signal)).rejects.toMatchObject({ code: 'SCOPE_DENIED' });
    expect(runReadOnly).not.toHaveBeenCalled();
  });

  it('使用锁定的插件文本生成 Markdown，并拒绝只有结构数据的新版草案', async () => {
    const runReadOnly = vi.fn<(prompt: string, signal: AbortSignal) => Promise<string>>();
    const baselineCommit = 'a'.repeat(40);
    const run = createWorkbenchDraftRunner({
      runReadOnly,
      resolveRepository: () => ({
        repositoryId: 'api',
        projectId: 'project',
        baselineCommit,
        path: '/not-used',
      }),
    });
    const original = requestOf({
      kind: 'requirement.doc',
      inputs: { brief: [briefRef] },
      repositoryIds: ['api'],
      read: async () => ({ title: '支付', goal: '完成支付' }),
    });
    const documentInstructions = '需要一张支付状态图，并逐项列出未知边界。';
    const request = {
      ...original,
      context: { ...original.context, config: { documentInstructions } },
      request: { kind: 'requirement.doc', inputs: original.context.inputs, documentInstructions },
    };
    const fields = {
      title: '支付',
      goals: ['完成支付'],
      successCriteria: ['订单已支付'],
      outOfScope: [],
      questions: [],
    };
    const markdown = '# 支付\n\n```mermaid\ngraph LR\nA --> B\n```';
    const signal = new AbortController().signal;
    runReadOnly.mockResolvedValueOnce(JSON.stringify(fields));
    await expect(run(request, signal)).rejects.toThrow('结构要求');
    runReadOnly.mockResolvedValueOnce(JSON.stringify({ ...fields, markdown }));
    await expect(run(request, signal)).resolves.toEqual({
      kind: 'draft',
      value: { ...fields, markdown },
    });
    expect(runReadOnly.mock.calls[1]?.[0]).toContain(documentInstructions);
  });

  it('完整说明直接解析，变更和回答与锁定制品一起送出', async () => {
    const doc = {
      title: '退款',
      goals: ['支持退款'],
      successCriteria: ['订单状态可见'],
      outOfScope: [],
      questions: [],
      markdown: '# 当前退款方案',
    };
    const runReadOnly = vi.fn(
      async (_prompt: string, _signal: AbortSignal, _research?: { mcpTools: string }) =>
        JSON.stringify({
          ...doc,
          markdown: doc.markdown + '\npassword=fixture-value\n## 数据生命周期',
        })
    );
    const readPublicPage = vi.fn();
    const baselineCommit = '1'.repeat(40);
    const run = createWorkbenchDraftRunner({
      resolveRepository: () => ({
        repositoryId: 'api',
        projectId: 'fixture',
        path: '/unused',
        baselineCommit,
      }),
      readPublicPage,
      runReadOnly,
    });
    const request = requestOf({
      kind: 'requirement.doc',
      inputs: { brief: [briefRef] },
      repositoryIds: ['api'],
      read: async () => ({
        title: '退款',
        goal: '支持退款',
        content: '成员可以从退款页提交申请；失败时状态留存。参考 https://example.invalid/more',
        repositories: [{ repositoryId: 'api', baselineCommit }],
      }),
    });
    const signal = new AbortController().signal;
    await expect(
      run(
        {
          ...request,
          request: {
            kind: 'requirement.doc',
            inputs: request.context.inputs,
            documentInstructions: '按 13 节 Harness 输出',
            requirementAnalysis: {
              previous: doc,
              answers: [{ question: '范围', answer: '只支持人工退款' }],
              feedback: '补充状态流转',
              researchMcpTools: 'docs:search',
            },
          },
        },
        signal
      )
    ).resolves.toEqual({
      kind: 'draft',
      value: { ...doc, markdown: doc.markdown + '\npassword=[REDACTED]\n## 数据生命周期' },
    });
    expect(readPublicPage).not.toHaveBeenCalled();
    expect(runReadOnly).toHaveBeenCalledOnce();
    const [prompt, passedSignal, options] = runReadOnly.mock.calls[0];
    expect(passedSignal).toBe(signal);
    expect(options).toEqual({ mcpTools: 'docs:search' });
    expect(prompt).toContain('按 13 节 Harness 输出');
    expect(prompt).toContain('当前退款方案');
    expect(prompt).toContain('只支持人工退款');
    expect(prompt).toContain('补充状态流转');
    expect(prompt).toContain('成员可以从退款页提交申请');
    expect(prompt).not.toContain('docs:search');
  });

  it.each([
    ['回复不是 JSON', '未给出有效的 JSON'],
    ['结构没有正文', '不符合此节点的结构'],
    ['章节内容不可见', '章节缺少正文：参考资料'],
  ])('默认模板在 %s 时自动修正一次，再交付完整文档和待澄清事项', async (failure, issue) => {
    const { run, runReadOnly, request, draft, completeSections } = defaultRequirementDraft();
    const { markdown: _markdown, ...fields } = draft;
    const invalid =
      failure === '回复不是 JSON'
        ? 'FAILED_RESPONSE_BODY'
        : failure === '结构没有正文'
          ? JSON.stringify(fields)
          : JSON.stringify({
              ...draft,
              markdown: [
                '# 退款',
                ...completeSections.slice(0, -1),
                '## 13. 参考资料\n\n<!-- FAILED_RESPONSE_BODY -->\n\n---\n\n### 资料来源\n\n> ### 只有一个被引用的标题',
              ].join('\n\n'),
            });
    runReadOnly.mockResolvedValueOnce(invalid).mockResolvedValueOnce(JSON.stringify(draft));

    const signal = new AbortController().signal;
    await expect(run(request, signal)).resolves.toEqual({ kind: 'draft', value: draft });
    expect(request.read).toHaveBeenCalledOnce();
    expect(runReadOnly).toHaveBeenCalledTimes(2);
    const [prompt, passedSignal, options] = runReadOnly.mock.calls[1];
    expect(prompt).toContain(runReadOnly.mock.calls[0][0]);
    expect(prompt).toContain(issue);
    expect(prompt).toContain('成员可从退款页提交申请');
    expect(prompt).not.toContain('private-fixture');
    expect(prompt).not.toContain('FAILED_RESPONSE_BODY');
    expect(passedSignal).toBe(signal);
    expect(options).toEqual({ mcpTools: 'docs:search' });
  });

  it('纠正仍然缺章时不发布半成品，也不无限重试', async () => {
    const { run, runReadOnly, request, draft, completeSections } = defaultRequirementDraft();
    runReadOnly.mockResolvedValue(
      JSON.stringify({
        ...draft,
        markdown: ['# 退款', ...completeSections.slice(0, -1)].join('\n'),
      })
    );

    await expect(run(request, new AbortController().signal)).rejects.toThrow('缺少章节：参考资料');
    expect(runReadOnly).toHaveBeenCalledTimes(2);
  });

  it('真实澄清、会话错误和已取消结果不触发自动重试', async () => {
    const { run, runReadOnly, request } = defaultRequirementDraft();
    const controller = new AbortController();
    const questions = ['哪些订单状态允许退款？'];
    runReadOnly.mockRejectedValueOnce(new ReadOnlyAgentClarification(questions));
    await expect(run(request, controller.signal)).resolves.toEqual({
      kind: 'draft',
      value: { kind: 'clarification', questions },
    });
    expect(runReadOnly).toHaveBeenCalledTimes(1);

    runReadOnly.mockRejectedValueOnce(new Error('network offline'));
    await expect(run(request, controller.signal)).rejects.toThrow('network offline');
    expect(runReadOnly).toHaveBeenCalledTimes(2);

    runReadOnly.mockImplementationOnce(async () => {
      controller.abort(new Error('cancelled'));
      return 'invalid draft';
    });
    await expect(run(request, controller.signal)).rejects.toThrow('cancelled');
    expect(runReadOnly).toHaveBeenCalledTimes(3);
  });

  it('调研工具明确拒绝读取权限时返回作业错误，不转为业务澄清或重试生成', async () => {
    const { run, runReadOnly, request } = defaultRequirementDraft();
    runReadOnly.mockResolvedValueOnce(JSON.stringify({ kind: 'permission-denied' }));
    await expect(run(request, new AbortController().signal)).rejects.toMatchObject({
      code: 'SCOPE_DENIED',
    });
    expect(runReadOnly).toHaveBeenCalledOnce();
  });

  it('认证失败不会发布草稿或自动纠错，即便有完整原始说明或历史资料稿', async () => {
    const { run, runReadOnly, request, draft } = defaultRequirementDraft();
    const error = new PluginError('SCOPE_DENIED', '模型服务需要认证。');
    runReadOnly.mockRejectedValue(error);
    const signal = new AbortController().signal;
    await expect(run(request, signal)).rejects.toBe(error);
    expect(runReadOnly).toHaveBeenCalledOnce();

    const history = {
      ...request,
      request: {
        kind: 'requirement.doc',
        documentInstructions: requirementAnalysisHarness,
        inputs: request.context.inputs,
        requirementAnalysis: {
          previous: draft,
          sourceMaterialDraft: true,
          answers: [{ question: draft.questions[0], answer: '仅订单所有人可审核。' }],
        },
      },
    };
    await expect(run(history, signal)).rejects.toBe(error);
    expect(runReadOnly).toHaveBeenCalledTimes(2);
  });

  it('可读链接使用实际正文，无文档工具权限的私库拒绝分析，带凭据链接要求修正输入', async () => {
    const runReadOnly = vi.fn(async (_prompt: string) =>
      JSON.stringify({ kind: 'clarification', questions: ['是否仅退款未支付订单？'] })
    );
    const readPublicPage = vi.fn().mockResolvedValue('公开正文：只退未完成订单');
    const baselineCommit = '1'.repeat(40);
    const run = createWorkbenchDraftRunner({
      resolveRepository: () => ({
        repositoryId: 'api',
        projectId: 'fixture',
        path: '/unused',
        baselineCommit,
      }),
      readPublicPage,
      runReadOnly,
    });
    const signal = new AbortController().signal;
    const invoke = (content: string) => {
      const request = requestOf({
        kind: 'requirement.doc',
        inputs: { brief: [briefRef] },
        repositoryIds: ['api'],
        read: async () => ({
          title: '退款',
          goal: '分析退款',
          content,
          repositories: [{ repositoryId: 'api', baselineCommit }],
        }),
      });
      return run(
        {
          ...request,
          request: {
            kind: 'requirement.doc',
            inputs: request.context.inputs,
            requirementAnalysis: {},
          },
        },
        signal
      );
    };
    await expect(invoke('https://example.invalid/requirement')).resolves.toEqual({
      kind: 'draft',
      value: { kind: 'clarification', questions: ['是否仅退款未支付订单？'] },
    });
    expect(readPublicPage).toHaveBeenCalledWith('https://example.invalid/requirement', signal);
    expect(runReadOnly.mock.calls[0][0]).toContain('公开正文：只退未完成订单');
    await expect(invoke('需求见 https://example.invalid/sales')).resolves.toMatchObject({
      value: { kind: 'clarification' },
    });
    expect(readPublicPage).toHaveBeenCalledWith('https://example.invalid/sales', signal);
    await expect(
      invoke('# 需求背景\n[需求说明](https://example.invalid/plan)')
    ).resolves.toMatchObject({
      value: { kind: 'clarification' },
    });
    expect(readPublicPage).toHaveBeenCalledWith('https://example.invalid/plan', signal);
    readPublicPage.mockRejectedValueOnce(new Error('provider-internal-error'));
    await expect(invoke('https://intranet.invalid/requirement')).rejects.toMatchObject({
      code: 'SCOPE_DENIED',
      message: expect.stringContaining('没有获准的只读文档工具'),
    });
    await expect(
      invoke('https://example.invalid/requirement?auth_token=secret-fixture')
    ).resolves.toMatchObject({
      value: { kind: 'clarification' },
    });
    await expect(invoke('ftp://example.invalid/requirement')).resolves.toMatchObject({
      value: { kind: 'clarification' },
    });
    expect(runReadOnly).toHaveBeenCalledTimes(3);
    expect(readPublicPage).toHaveBeenCalledTimes(4);
  });

  it('验证草案数据结构，并拒绝晚到的已取消结果', async () => {
    const controller = new AbortController();
    const baselineCommit = '1'.repeat(40);
    const runReadOnly = vi.fn<(prompt: string, signal: AbortSignal) => Promise<string>>();
    const output: Json = {
      title: '取消订单',
      goals: ['可以撤销'],
      successCriteria: ['可重复操作'],
      outOfScope: [],
      questions: [],
    };
    const run = createWorkbenchDraftRunner({
      runReadOnly,
      resolveRepository: () => ({
        repositoryId: 'api',
        projectId: 'project',
        baselineCommit,
        path: '/not-used',
      }),
    });
    const request = requestOf({
      kind: 'requirement.doc',
      inputs: { brief: [briefRef] },
      repositoryIds: ['api'],
      read: async () => ({
        title: '取消订单',
        goal: '取消未支付订单',
        repositories: [{ repositoryId: 'api', baselineCommit }],
      }),
    });

    runReadOnly.mockResolvedValueOnce('{"wrong":true}');
    await expect(run(request, controller.signal)).rejects.toThrow('结构要求');
    runReadOnly.mockResolvedValueOnce(JSON.stringify(output));
    await expect(run(request, controller.signal)).resolves.toEqual({
      kind: 'draft',
      value: output,
    });
    runReadOnly.mockImplementationOnce(async () => {
      controller.abort(new Error('cancelled'));
      return JSON.stringify(output);
    });
    await expect(run(request, controller.signal)).rejects.toThrow('cancelled');
  });
});
