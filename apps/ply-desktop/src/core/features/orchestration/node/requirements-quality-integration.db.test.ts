import { execFileSync } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openFixture, reopenFixture } from '@tooling/utils/db';
import { expect, it, vi } from 'vitest';
import type { GeneralAgentTaskRunner } from '@core/features/agents/api/general-agent-task';
import { createWorkspaceRegistry } from '@core/features/workspaces/api/node/registry';
import { appSettingsContributions } from '@core/manifests/node/settings-contributions';
import { projects } from '@core/services/app-db/node/schema';
import { createAppSettingsService } from '@core/services/settings/node';
import type { Json } from '../api/plugins/protocol';
import {
  authoringRequestSchema,
  requirementAnalysisCheckpointSchema,
  requirementQualityProofSchema,
  technicalQualityProofSchema,
} from '../api/plugins/schemas';
import { DEFAULT_WORKBENCH_TEMPLATE_ID, type WorkbenchAction } from '../api/workbench-contract';
import {
  activeWorkflowAttempt,
  refKey,
  selectedWorkflowDelivery,
  type WorkflowState,
} from '../api/workflow-state';
import { createRequirementDocumentSaver } from './delivery/requirement-documents';
import { createReadonlyWorkbenchAuthoring } from './host/authoring';
import { createWorkbenchHost } from './host/workbench-host';
import { createWorkflowPluginPolicy } from './plugin-policy';
import { createWorkbenchRepository } from './workbench-repository';
import { createWorkbenchService } from './workbench-service';

function required<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error('缺少预期的工作台状态');
  return value;
}

it('验收报告独立保存；澄清后必须重验，且仅签收能解锁下一阶段', { timeout: 60_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'ply-requirement-quality-'));
  const initialFixture = await openFixture('empty');
  let fixture = initialFixture;
  const nodeId = 'requirements';
  const technicalId = 'technical-design';
  const repositoryId = 'quality-repository';
  const projectId = 'quality-project';
  const id = crypto.randomUUID();
  const gate = '为重复请求定义可观察的预期结果。';
  const initialMarkdown = '# 取消订单\n\n仅支持取消未支付的订单。';
  const evidence = '重复取消不会再次退款。';
  const completedMarkdown = initialMarkdown + '\n\n' + evidence;
  const feedback = '补充幂等取消的接口响应。';
  const finalEvidence = '对重复取消返回相同的已取消状态，不再次退款。';
  const finalMarkdown = initialMarkdown + '\n\n' + finalEvidence;
  const initialDraft = {
    title: '取消订单',
    goals: ['取消未支付订单'],
    successCriteria: ['取消后展示正确订单状态'],
    outOfScope: ['已支付订单'],
    questions: [],
    markdown: initialMarkdown,
  };
  const pass = {
    summary: '符合质量门禁。',
    checks: [{ ruleIndex: 0, passed: true, score: 85, evidence }],
    goals: ['仅支持取消未支付的订单。'],
    successCriteria: [evidence],
    outOfScope: [],
  };
  const finalPass = {
    ...pass,
    summary: '已明确幂等取消的接口响应。',
    checks: [{ ruleIndex: 0, passed: true, score: 100, evidence: finalEvidence }],
    successCriteria: [finalEvidence],
  };
  const reject = {
    summary: '需要明确重复请求。',
    checks: [
      {
        ruleIndex: 0,
        passed: false,
        score: 30,
        evidence: '缺少重复取消的说明。',
        suggestion: '补充重复取消的预期。',
      },
    ],
  };
  const technicalGate = '明确定义取消接口契约。';
  const technicalSummary = '取消接口只更新未支付订单。';
  const technicalModule = '订单模块负责原子状态更新。';
  const technicalContract = '重复请求返回相同的取消状态。';
  const technicalInitial = '# 取消订单技术方案\n\n' + technicalSummary + '\n\n' + technicalModule;
  const technicalFinal = technicalInitial + '\n\ncancel：取消订单。' + technicalContract;
  const technicalRejected = {
    summary: '缺少接口契约。',
    checks: [
      {
        ruleIndex: 0,
        passed: false,
        score: 30,
        evidence: '接口未定义。',
        suggestion: '补齐契约。',
      },
    ],
  };
  const technicalAccepted = {
    summary: '契约明确。',
    checks: [{ ruleIndex: 0, passed: true, score: 100, evidence: technicalContract }],
    technical: {
      summary: technicalSummary,
      modules: [{ repositoryId, path: '.', description: technicalModule }],
      interfaces: [{ id: 'cancel', title: '取消订单', contract: technicalContract }],
    },
  };
  const runGeneralTask = vi
    .fn<GeneralAgentTaskRunner>()
    .mockResolvedValueOnce(JSON.stringify(initialDraft))
    .mockResolvedValueOnce(JSON.stringify(reject))
    .mockResolvedValueOnce(JSON.stringify(pass))
    .mockResolvedValueOnce(JSON.stringify({ ...initialDraft, markdown: finalMarkdown }))
    .mockResolvedValueOnce(JSON.stringify(finalPass));
  const runTechnicalTask = vi
    .fn<GeneralAgentTaskRunner>()
    .mockResolvedValueOnce(
      JSON.stringify({ kind: 'technical', markdown: technicalInitial, questions: [] })
    )
    .mockResolvedValueOnce(JSON.stringify(technicalRejected))
    .mockResolvedValueOnce(JSON.stringify(technicalAccepted));
  let host: ReturnType<typeof createWorkbenchHost> | undefined;
  let service: ReturnType<typeof createWorkbenchService> | undefined;
  try {
    const path = join(root, 'repo');
    const git = (...args: string[]) =>
      execFileSync('git', args, { encoding: 'utf8', stdio: 'pipe' }).trim();
    git('init', '-q', '-b', 'main', path);
    git(
      '-C',
      path,
      '-c',
      'user.name=Test',
      '-c',
      'user.email=ply@example.invalid',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '--allow-empty',
      '-qm',
      'baseline'
    );
    const baselineCommit = git('-C', path, 'rev-parse', 'HEAD');
    createWorkspaceRegistry(fixture.db).adopt({
      id: repositoryId,
      kind: 'repository',
      type: 'local',
      location: 'local',
      observedStatus: 'present',
      path,
    });
    fixture.db
      .insert(projects)
      .values({ id: projectId, name: '订单', repositoryWorkspaceId: repositoryId })
      .run();
    const loadProject = async () => ({
      id: projectId,
      type: 'local' as const,
      path,
      repositoryWorkspaceId: repositoryId,
    });
    const resolveRepository = (_id: string, repo: string) =>
      repo === repositoryId ? { path, projectId, repositoryId, baselineCommit } : null;
    let execution: Parameters<GeneralAgentTaskRunner>[0]['execution'] = {
      provider: 'codex',
      model: { key: 'model', value: 'quality-fixture' },
      effort: { key: 'reasoning_effort', value: 'medium' },
    };
    const authorDraft = createReadonlyWorkbenchAuthoring({
      resolveRepository,
      runGeneralTask,
      getExecution: () => execution,
    });
    const authorTechnicalDraft = createReadonlyWorkbenchAuthoring({
      resolveRepository,
      runGeneralTask: runTechnicalTask,
      getExecution: () => execution,
    });
    host = createWorkbenchHost({
      directory: join(root, 'jobs'),
      resolveRepository,
      task: {
        allocate: async () => {
          throw new Error('不应分配开发工作树');
        },
        dispatch: async () => {
          throw new Error('不应派发开发任务');
        },
        cancel: async () => {},
      },
      authorDraft: (request, signal, jobId) => {
        const { kind } = authoringRequestSchema.parse(request.request);
        if (kind === 'requirement.doc') return authorDraft(request, signal, jobId);
        if (kind === 'technical.doc') return authorTechnicalDraft(request, signal, jobId);
        return Promise.resolve({
          kind: 'runner-error',
          message: '本测试仅运行需求和技术文档 Agent',
        });
      },
    });
    const settings = () =>
      createAppSettingsService({ db: fixture.db, contributions: appSettingsContributions });
    await expect(
      settings().update('plugins', {
        disabledPluginIds: [],
        textOverrides: { 'ply.requirements': { qualityGate: '过'.repeat(501) } },
      })
    ).rejects.toThrow(/质量门禁/);
    await settings().update('plugins', {
      disabledPluginIds: [],
      textOverrides: {
        'ply.requirements': { documentInstructions: '根据材料编写需求正文。', qualityGate: gate },
        'ply.technical-design': {
          documentInstructions: '根据需求设计接口。',
          qualityGate: technicalGate,
        },
      },
    });
    const open = () => {
      const repository = createWorkbenchRepository<WorkflowState>(fixture.db);
      const saver = createRequirementDocumentSaver({
        directory: () => join(root, 'documents'),
        state: (key) => repository.get(key)?.state,
      });
      const technicalSaver = createRequirementDocumentSaver({
        kind: 'technical.doc',
        directory: () => join(root, 'documents'),
        state: (key) => repository.get(key)?.state,
      });
      const policy = createWorkflowPluginPolicy(settings());
      const result = createWorkbenchService(
        fixture.db,
        loadProject,
        host,
        async (key) => {
          await saver.reconcile(key);
          await technicalSaver.reconcile(key);
        },
        undefined,
        undefined,
        policy.isEnabled,
        policy.readTextOverrides,
        saver.errorFor,
        undefined,
        undefined,
        technicalSaver.errorFor
      );
      return { result, saver, technicalSaver };
    };
    const opened = open();
    service = opened.result;
    const template = required(
      service.procedures.workbenchTemplates().find(({ id }) => id === DEFAULT_WORKBENCH_TEMPLATE_ID)
    );
    await service.procedures.workbenchCreate({
      id,
      title: '取消订单',
      goal: '支持幂等取消',
      content: '用户希望取消尚未支付的订单。',
      strategy: 'branch',
      template: { id: template.id, version: template.version },
      projects: [
        {
          projectId,
          sourceBranch: { type: 'local', branch: 'main' },
          integrationBranch: 'requirements/quality',
        },
      ],
    });
    const get = () => required(service).procedures.workbenchGet({ id });
    const act = (action: WorkbenchAction) =>
      required(service).procedures.workbenchAct({ id, action });
    const currentState = async () => required((await get()).state);
    async function until(status: 'waiting' | 'delivered', targetId = nodeId) {
      await expect
        .poll(
          async () => {
            await required(service).recover(id);
            const current = activeWorkflowAttempt(await currentState(), targetId);
            return (
              current?.status === status &&
              (status === 'delivered' || current.waiting?.request.kind === 'form')
            );
          },
          { timeout: 10_000 }
        )
        .toBe(true);
      return required(activeWorkflowAttempt(await currentState(), targetId));
    }
    async function form(targetId = nodeId) {
      const attempt = await until('waiting', targetId);
      const waiting = required(attempt.waiting);
      const state = await currentState();
      const checkpoint = requirementAnalysisCheckpointSchema.parse(
        required(state.artifacts.find(({ ref }) => refKey(ref) === refKey(waiting.checkpoint)))
          .value
      );
      return { attempt, waiting, checkpoint };
    }
    const replyTo = (
      { attempt, waiting }: Awaited<ReturnType<typeof form>>,
      value: Json
    ): WorkbenchAction => ({
      kind: 'resume',
      nodeId: attempt.nodeId,
      attemptId: attempt.id,
      requestId: waiting.request.id,
      eventId: crypto.randomUUID(),
      value,
    });
    const reply = async (value: Json) => act(replyTo(await form(), value));

    const initial = await get();
    expect(activeWorkflowAttempt(required(initial.state), nodeId)).toBeUndefined();
    expect(initial.availableActions[nodeId].start).toBe(true);
    expect(runGeneralTask).not.toHaveBeenCalled();
    await act({ kind: 'start', nodeId });
    expect((await form()).checkpoint).toMatchObject({
      qualityGate: [gate],
      suggestion: { markdown: initialMarkdown },
    });
    await settings().update('plugins', {
      disabledPluginIds: [],
      textOverrides: { 'ply.requirements': { qualityGate: '仅用于以后新建需求。' } },
    });
    await reply({ kind: 'submit', markdown: initialMarkdown, successCriteria: ['试图直接提交'] });
    expect(selectedWorkflowDelivery(await currentState(), nodeId)).toBeUndefined();
    expect(runGeneralTask).toHaveBeenCalledTimes(1);
    const startReview = replyTo(await form(), {
      kind: 'review-quality',
      markdown: initialMarkdown,
    });
    await act(startReview);
    const failed = (await form()).checkpoint;
    expect(failed.qualityReview?.result).toEqual(reject);
    expect(failed.suggestion?.markdown).toBe(initialMarkdown);
    expect((await currentState()).operations).toContainEqual(
      expect.objectContaining({
        jobIdentity: 'quality-ordinal',
        service: 'authoring.draft',
        result: { id: expect.stringMatching(/^quality-\d+$/u) },
      })
    );
    const revisionAfterReview = (await get()).revision;
    expect((await act(startReview)).revision).toBe(revisionAfterReview);
    expect(runGeneralTask).toHaveBeenCalledTimes(2);
    expect(runGeneralTask.mock.calls[1]?.[0].execution.provider).toBe('codex');
    expect((await get()).availableActions[technicalId].start).toBe(false);
    await reply({ kind: 'sign-quality' });
    const rejectedSign = await form();
    expect(rejectedSign.checkpoint.qualityError).toMatch(/全部通过后才能签收/u);
    expect(selectedWorkflowDelivery(await currentState(), nodeId)).toBeUndefined();
    const workingPath = required(opened.saver.workingPathFor(id));
    expect(await readFile(workingPath, 'utf8')).toBe(initialMarkdown);

    service.dispose();
    fixture = reopenFixture(fixture);
    service = open().result;
    expect((await form()).checkpoint.qualityReview?.result).toEqual(reject);
    await reply({ kind: 'save', markdown: completedMarkdown });
    expect((await form()).checkpoint.qualityReview).toBeUndefined();
    await reply({ kind: 'review-quality', markdown: completedMarkdown });
    const firstPass = await form();
    expect(firstPass.checkpoint.qualityReview).toEqual({ rules: [gate], result: pass });
    expect(selectedWorkflowDelivery(await currentState(), nodeId)).toBeUndefined();
    expect((await get()).availableActions[technicalId].start).toBe(false);
    expect(await readFile(workingPath, 'utf8')).toBe(completedMarkdown);

    // An already-passing draft can still be clarified. Its previous request
    // must no longer permit signing the revised or in-progress document.
    const staleSign = replyTo(firstPass, { kind: 'sign-quality' });
    await act(replyTo(firstPass, { kind: 'revise', feedback, markdown: completedMarkdown }));
    await expect(act(staleSign)).rejects.toMatchObject({ code: 'INVALID_EVENT' });
    const clarified = await form();
    expect(clarified.checkpoint).toMatchObject({
      qualityReviewAttempted: true,
      suggestion: { markdown: finalMarkdown },
    });
    expect(clarified.checkpoint.qualityReview).toBeUndefined();
    expect(runGeneralTask.mock.calls[3]?.[0].prompt).toContain(feedback);
    execution = {
      provider: 'claude',
      model: { key: 'model', value: 'quality-fixture' },
      effort: { key: 'effort', value: 'high' },
    };
    await reply({ kind: 'review-quality', markdown: finalMarkdown });
    const finalReview = await form();
    expect(finalReview.checkpoint.qualityReview).toEqual({ rules: [gate], result: finalPass });
    expect((await get()).availableActions[technicalId].start).toBe(false);
    expect(selectedWorkflowDelivery(await currentState(), nodeId)).toBeUndefined();

    const prompt = runGeneralTask.mock.calls.at(-1)?.[0];
    expect(prompt?.prompt).toContain(gate);
    expect(prompt?.prompt).toContain(finalEvidence);
    expect(prompt?.prompt).not.toContain('仅用于以后新建需求');
    expect(prompt?.research).toBeUndefined();
    expect(prompt?.execution).toEqual(execution);
    expect(runGeneralTask).toHaveBeenCalledTimes(5);

    const finalSign = replyTo(finalReview, { kind: 'sign-quality' });
    const beforeSignRevision = (await get()).revision;
    service.dispose();
    const earlierFixture = fixture;
    fixture = reopenFixture(fixture);
    earlierFixture.close();
    service = open().result;
    expect((await form()).checkpoint.qualityReview?.result).toEqual(finalPass);
    expect((await get()).revision).toBe(beforeSignRevision);
    await act(finalSign);
    await until('delivered');
    const signed = await currentState();
    const delivery = required(selectedWorkflowDelivery(signed, nodeId));
    const documentRef = required(delivery.outputs.document?.[0]);
    expect(documentRef.id).toMatch(/^[0-9a-f-]{36}$/u);
    expect(signed.artifacts.find(({ ref }) => refKey(ref) === refKey(documentRef))).toMatchObject({
      value: {
        successCriteria: [finalEvidence],
        goals: ['仅支持取消未支付的订单。'],
        markdown: finalMarkdown,
      },
    });
    expect(delivery.outputs.quality).toHaveLength(1);
    const proofRef = required(delivery.outputs.quality?.[0]);
    const proof = requirementQualityProofSchema.parse(
      signed.artifacts.find(({ ref }) => refKey(ref) === refKey(proofRef))?.value
    );
    expect(proof).toEqual({ document: documentRef, rules: [gate], result: finalPass });
    expect(signed.decisions).toContainEqual(
      expect.objectContaining({ nodeId, deliveryId: delivery.id, kind: 'accepted' })
    );

    await act(finalSign);
    expect((await currentState()).decisions.filter((item) => item.nodeId === nodeId)).toHaveLength(
      1
    );
    expect(runGeneralTask).toHaveBeenCalledTimes(5);
    expect(await readFile(workingPath, 'utf8')).toBe(finalMarkdown);
    const documents = join(root, 'documents');
    const names = (await readdir(documents)).filter(
      (name) => !name.startsWith('.') && name.endsWith('.md')
    );
    const approvedName = required(names.find((name) => /-已验收-\d+\.md$/u.test(name)));
    expect(await readFile(join(documents, approvedName), 'utf8')).toBe(finalMarkdown);
    for (const name of names) {
      const body = await readFile(join(documents, name), 'utf8');
      expect(body).not.toMatch(/需求质量验收报告|ply:requirements-quality-review/u);
    }
    // The full workflow dispatches the technical draft only after the requirement is signed.
    const technical = await form(technicalId);
    expect(technical.checkpoint).toMatchObject({
      qualityGate: [technicalGate],
      suggestion: { kind: 'technical', markdown: technicalInitial },
    });
    const technicalPrompt = runTechnicalTask.mock.calls[0]?.[0];
    expect(technicalPrompt?.prompt).toContain(finalEvidence);
    expect(technicalPrompt?.prompt).toContain('根据需求设计接口。');
    expect(technicalPrompt?.research).toBeUndefined();
    const downstreamIds = ['test-design', 'development-plan'];
    const expectBlocked = async () => {
      const detail = await get();
      for (const downstreamId of downstreamIds) {
        expect(detail.availableActions[downstreamId].start).toBe(false);
        expect(activeWorkflowAttempt(required(detail.state), downstreamId)).toBeUndefined();
      }
    };
    const technicalReply = async (value: Json) => act(replyTo(await form(technicalId), value));
    await expectBlocked();
    await technicalReply({ kind: 'review-quality', markdown: technicalInitial });
    expect((await form(technicalId)).checkpoint.qualityReview?.result).toEqual(technicalRejected);
    await technicalReply({ kind: 'sign-quality' });
    expect(selectedWorkflowDelivery(await currentState(), technicalId)).toBeUndefined();
    await expectBlocked();
    await technicalReply({ kind: 'save', markdown: technicalFinal });
    expect((await form(technicalId)).checkpoint.qualityReview).toBeUndefined();
    await technicalReply({ kind: 'review-quality', markdown: technicalFinal });
    expect((await form(technicalId)).checkpoint.qualityReview?.result).toEqual(technicalAccepted);
    expect(runTechnicalTask.mock.calls[2]?.[0]).toMatchObject({
      prompt: expect.stringContaining(technicalContract),
    });
    expect(runTechnicalTask.mock.calls[2]?.[0].research).toBeUndefined();
    await expectBlocked();
    await technicalReply({ kind: 'sign-quality' });
    await until('delivered', technicalId);
    const afterTechnical = await currentState();
    const signedTechnical = required(selectedWorkflowDelivery(afterTechnical, technicalId));
    const valueFor = (ref: { id: string; kind: string; schemaVersion: number; revision: string }) =>
      afterTechnical.artifacts.find((item) => refKey(item.ref) === refKey(ref))?.value;
    expect(valueFor(signedTechnical.outputs.document[0])).toEqual({
      ...technicalAccepted.technical,
      markdown: technicalFinal,
      questions: [],
    });
    expect(valueFor(signedTechnical.outputs.interfaces[0])).toEqual({
      interfaces: technicalAccepted.technical.interfaces,
    });
    const technicalProof = technicalQualityProofSchema.parse(
      valueFor(signedTechnical.outputs.quality[0])
    );
    expect(technicalProof.document).toEqual(signedTechnical.outputs.document[0]);
    expect(activeWorkflowAttempt(afterTechnical, 'test-design')?.inputs.technical).toEqual(
      signedTechnical.outputs.document
    );
    const savedTechnical = (await readdir(documents)).find((name) =>
      /^技术方案-.*-已验收-/u.test(name)
    );
    expect(await readFile(join(documents, required(savedTechnical)), 'utf8')).toBe(technicalFinal);
    expect(await readFile(workingPath, 'utf8')).toBe(finalMarkdown);
  } finally {
    service?.dispose();
    await host?.dispose();
    if (fixture !== initialFixture) fixture.close();
    initialFixture.close();
    await rm(root, { recursive: true, force: true });
  }
});
