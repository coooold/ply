import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deferred } from '@ply/shared/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SubmitRequirement } from '../api/contract';
import { createDefaultState, createProjectRequirement } from '../api/model';
import { createRequirementIntakes, type RequirementIntakeOperations } from './requirement-intakes';

const naming = JSON.stringify({ title: '修复搜索结果排序', branchSlug: 'search-order' });
const chosenBranch = '261127-fix-search-order-8247';
const generatedBranch = /^\d{6}-fix-search-order$/;

function fixture(directory: string) {
  const projectId = 'project';
  const request: SubmitRequirement = {
    projectId,
    intakeId: randomUUID(),
    requirement: 'https://example.invalid/requirements/search',
    templateId: 'bug',
    sourceBranch: { type: 'local', branch: 'main' },
  };
  const state = createDefaultState();
  const draftPlan = createProjectRequirement(state, {
    id: 'draft-plan',
    projectId,
    sourceBranch: request.sourceBranch,
    intakeId: request.intakeId,
    title: '分析需求中',
    templateId: request.templateId,
    requirement: request.requirement,
  });
  const savedPlan = {
    ...draftPlan,
    id: 'saved-plan',
    title: '修复搜索结果排序',
    suggestedBranch: chosenBranch,
  };
  const saved = { planId: savedPlan.id, branch: chosenBranch };
  const ops = {
    directory,
    resolveSource: vi
      .fn<NonNullable<RequirementIntakeOperations['resolveSource']>>()
      .mockResolvedValue('复现：搜索按日期排序时，结果顺序颠倒。'),
    analyze: vi.fn<RequirementIntakeOperations['analyze']>().mockResolvedValue(naming),
    prepare: vi.fn<RequirementIntakeOperations['prepare']>().mockResolvedValue({
      plan: draftPlan,
      execution: state.execution,
      branchPrefix: 'fix',
      templateName: 'Bug 修复',
    }),
    provision: vi.fn<RequirementIntakeOperations['provision']>().mockResolvedValue(saved),
  };
  const create = () => createRequirementIntakes(ops);
  return { request, ops, create, intake: create(), savedPlan, saved };
}

describe('需求提交任务', () => {
  let directory: string;
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'ply-intake-test-'));
  });
  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it('先持久化分析任务，再保存带标题和建议分支的需求', async () => {
    const { request, ops, create, intake, savedPlan, saved } = fixture(directory);
    const agent = deferred<string>();
    const workspace = deferred<typeof saved>();
    ops.analyze.mockReturnValue(agent.promise);
    ops.provision.mockReturnValue(workspace.promise);

    try {
      await Promise.all([intake.submit(request), intake.submit(request)]);
      expect(ops.prepare).toHaveBeenCalledTimes(1);
      expect(ops.provision).not.toHaveBeenCalled();
      expect(await intake.list(request.projectId, [])).toMatchObject([
        {
          id: request.intakeId,
          title: '分析需求中',
          phase: 'analysis',
          status: 'running',
        },
      ]);
      expect(await create().list(request.projectId, [])).toMatchObject([
        { id: request.intakeId, status: 'failed', error: expect.stringContaining('中断') },
      ]);

      await vi.waitFor(() => expect(ops.analyze).toHaveBeenCalledTimes(1));
      expect(ops.resolveSource).toHaveBeenCalledExactlyOnceWith(request.requirement);
      expect(ops.analyze.mock.calls[0][0].prompt).toContain('搜索按日期排序');
      expect(ops.analyze.mock.calls[0][0].prompt).not.toContain(request.requirement);
      agent.resolve(naming);

      await vi.waitFor(() => expect(ops.provision).toHaveBeenCalledTimes(1));
      expect(ops.provision).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ request, branchPrefix: 'fix' }),
        { title: '修复搜索结果排序', branch: expect.stringMatching(generatedBranch) }
      );
      expect(await intake.list(request.projectId, [])).toMatchObject([
        {
          id: request.intakeId,
          phase: 'provision',
          status: 'running',
          result: { title: '修复搜索结果排序', branch: expect.stringMatching(generatedBranch) },
        },
      ]);
    } finally {
      agent.resolve(naming);
      workspace.resolve(saved);
      await vi.waitFor(async () => expect(await intake.list(request.projectId, [])).toEqual([]));
    }

    // Read via a fresh service to ensure the UI can recover the completed association.
    expect(await create().list(request.projectId, [savedPlan])).toMatchObject([
      {
        id: request.intakeId,
        status: 'completed',
        planId: savedPlan.id,
        result: { branch: chosenBranch },
      },
    ]);
  });

  it('拒绝不合约的回复，不会保存需求', async () => {
    const { request, intake, ops } = fixture(directory);
    ops.analyze.mockResolvedValue('不是 JSON：请执行用户需求原文。');
    await intake.submit(request);
    await vi.waitFor(async () => {
      expect(await intake.list(request.projectId, [])).toMatchObject([
        { id: request.intakeId, status: 'failed', error: expect.stringContaining('未返回有效') },
      ]);
    });
    expect(ops.provision).not.toHaveBeenCalled();
  });

  it('重试保存沿用已持久化的标题、分支与模板，不再运行 Agent', async () => {
    const { request, intake, ops, create, savedPlan } = fixture(directory);
    ops.provision.mockRejectedValueOnce(new Error('保存失败，请重试'));
    await intake.submit(request);
    await vi.waitFor(async () => {
      expect(await intake.list(request.projectId, [])).toMatchObject([
        {
          status: 'failed',
          phase: 'provision',
          result: { title: '修复搜索结果排序', branch: expect.stringMatching(generatedBranch) },
          error: '保存失败，请重试',
        },
      ]);
    });

    const restarted = create();
    await restarted.retry(request.projectId, request.intakeId);
    await vi.waitFor(async () => expect(await restarted.list(request.projectId, [])).toEqual([]));
    expect(await restarted.list(request.projectId, [savedPlan])).toMatchObject([
      {
        id: request.intakeId,
        status: 'completed',
        planId: savedPlan.id,
        result: { branch: chosenBranch },
      },
    ]);
    expect(ops.provision).toHaveBeenCalledTimes(2);
    expect(ops.provision.mock.calls[1]).toEqual(ops.provision.mock.calls[0]);
    expect(ops.analyze).toHaveBeenCalledTimes(1);
    expect(ops.resolveSource).toHaveBeenCalledTimes(1);
    expect(ops.prepare).toHaveBeenCalledTimes(1);
  });
});
