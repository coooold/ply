import { execFileSync } from 'node:child_process';
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createBuiltinRegistry, createDefaultTemplate } from '../../api/plugins/builtins';
import { bindRequirement, lockTemplate } from '../../api/plugins/graph';
import { schemaRef, type Ref } from '../../api/plugins/protocol';
import {
  REQUIREMENT_ANALYSIS_DRAFT_KIND,
  requirementAnalysisDraftSchema,
} from '../../api/plugins/schemas';
import type { WorkflowState } from '../../api/workflow-state';
import { createWorkflowState } from '../engine/engine';
import { createRequirementDocumentSaver } from './requirement-documents';

const brief = { ...schemaRef('requirement.brief'), id: 'brief', revision: '1' };
const draft = { ...schemaRef(REQUIREMENT_ANALYSIS_DRAFT_KIND), id: 'draft', revision: '1' };
const otherDraft = { ...draft, revision: '2' };
const approved = { ...schemaRef('requirement.doc'), id: 'approved', revision: '1' };
const notApproved = { ...approved, revision: '2' };
const markdown = '# 背景\n\n```mermaid\ngraph LR\nA --> B\n```\n';

function makeState(): WorkflowState {
  const state = createWorkflowState(
    lockTemplate(createBuiltinRegistry(), bindRequirement(createDefaultTemplate(), brief)),
    ['repo']
  );
  const fields = {
    title: '../订单:取消',
    goals: ['取消订单'],
    successCriteria: ['订单状态已更新'],
    outOfScope: [],
    questions: [],
  };
  const attemptId = 'attempt-document';
  const nodeId = state.template.nodes.find(({ type }) => type === 'ply.requirements')!.id;
  state.attempts.push({
    id: attemptId,
    nodeId,
    status: 'delivered',
    inputs: {},
    startedAt: '2026-11-29',
    consumedEvents: [],
  });
  state.artifacts.push(
    { ref: draft, attemptId, value: { ...fields, markdown } },
    { ref: notApproved, attemptId, value: { ...fields, markdown: '# 未签收\n' } },
    { ref: otherDraft, attemptId: 'unrelated-attempt', value: { ...fields, markdown: '# 外部\n' } }
  );
  return state;
}

function decideDocument(
  state: WorkflowState,
  ref: Ref,
  revision: string,
  body: string,
  accept = true
) {
  const original = state.artifacts[0];
  const attempt = state.attempts[0];
  const id = 'delivery-' + revision;
  state.artifacts.push({
    ref,
    attemptId: attempt.id,
    value: { ...requirementAnalysisDraftSchema.parse(original.value), markdown: body },
  });
  state.deliveries.push({
    id,
    nodeId: attempt.nodeId,
    attemptId: attempt.id,
    inputs: {},
    outputs: { document: [ref] },
    report: brief,
    check: 'pass',
    createdAt: '2026-11-29',
  });
  state.selected[attempt.nodeId] = id;
  if (accept)
    state.decisions.push({
      deliveryId: id,
      nodeId: attempt.nodeId,
      ownerId: 'owner',
      kind: 'accepted',
      note: '确认',
      createdAt: '2026-11-29',
    });
}

describe('本机需求文档保存', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await realpath(await mkdtemp(join(tmpdir(), 'ply-req-documents-')));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('旧的待澄清资料整理稿仍可按原文保存', async () => {
    const state = makeState();
    const value = requirementAnalysisDraftSchema.parse({
      ...requirementAnalysisDraftSchema.parse(state.artifacts[0].value),
      markdown: '# 取消订单\n\n> 资料整理稿，未执行 AI 调研。\n\n取消后显示已取消。',
      questions: ['取消失败时显示什么提示？'],
      successCriteria: [],
    });
    state.artifacts[0] = { ...state.artifacts[0], value };
    const saver = createRequirementDocumentSaver({ directory: () => dir, state: () => state });
    await saver.reconcile('r');
    const files = await readdir(dir);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/-草稿-.*\.md$/u);
    expect(await readFile(join(dir, files[0]), 'utf8')).toBe(value.markdown);
  });

  it('保存真实 Markdown 的每轮草稿和验收版本，不含未签收或无关制品', async () => {
    const state = makeState();
    const destination = join(dir, 'not-yet-created', 'docs');
    const saver = createRequirementDocumentSaver({
      directory: () => destination,
      state: () => state,
    });
    const id = '../../打包测试';
    await Promise.all([saver.reconcile(id), saver.reconcile(id)]);
    const first = await readdir(destination);
    expect(first).toHaveLength(1);
    expect(first[0]).toMatch(/^订单-取消-.*草稿-.*\.md$/u);
    expect(await readFile(join(destination, first[0]), 'utf8')).toBe(markdown);

    const next = { ...state.artifacts[0], ref: { ...draft, revision: '3' } };
    state.artifacts.push(next);
    decideDocument(state, approved, '1', '# 签收 1\n');
    decideDocument(state, { ...approved, revision: '3' }, '3', '# 签收 3\n');

    await saver.reconcile(id);
    const files = await readdir(destination);
    expect(files).toHaveLength(4);
    expect(saver.errorFor(id)).toBeUndefined();
    expect(files.filter((file) => file.includes('已验收'))).toHaveLength(2);
    expect(
      await Promise.all(files.map((file) => readFile(join(destination, file), 'utf8')))
    ).toEqual(expect.arrayContaining([markdown, '# 签收 1\n', '# 签收 3\n']));

    // Process restart: existing same-content files prove publication succeeded.
    const restarted = createRequirementDocumentSaver({
      directory: () => destination,
      state: () => state,
    });
    await restarted.reconcile(id);
    expect(restarted.errorFor(id)).toBeUndefined();
    expect(await readdir(destination)).toEqual(files);
  });

  it('拒绝 Git 工作树、普通仓库、裸仓库和指向仓库内部的符号链接', async () => {
    const repo = join(dir, 'repo');
    const bare = join(dir, 'bare');
    const checkout = join(dir, 'worktree');
    const git = (...args: string[]) => execFileSync('git', args, { stdio: 'pipe' });
    git('init', '-q', '-b', 'main', repo);
    git(
      '-C',
      repo,
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.invalid',
      '-c',
      'commit.gpgSign=false',
      '-c',
      'core.hooksPath=/dev/null',
      'commit',
      '-qm',
      'base',
      '--allow-empty'
    );
    git('-C', repo, 'worktree', 'add', '--detach', checkout, 'HEAD');
    git('init', '-q', '--bare', bare);
    await symlink(repo, join(dir, 'alias'));
    const state = makeState();
    for (const base of [repo, checkout, bare, join(dir, 'alias')]) {
      const saver = createRequirementDocumentSaver({
        directory: () => join(base, 'cannot-create-here'),
        state: () => state,
      });
      await saver.reconcile('x');
      expect(saver.errorFor('x')).toContain('Git 仓库或工作树之外');
      expect(await readdir(base)).not.toContain('cannot-create-here');
    }
  }, 30_000);

  it('已存在文件不同则不覆盖，也不跟随目标软链；移除阻塞项后可重试', async () => {
    const options = { directory: () => dir, state: makeState };
    await createRequirementDocumentSaver(options).reconcile('x');
    const savedFile = join(dir, (await readdir(dir))[0]);
    await writeFile(savedFile, '手写备注');
    const service = createRequirementDocumentSaver(options);
    await service.reconcile('x');
    expect(service.errorFor('x')).toContain('不会覆盖');
    expect(await readFile(savedFile, 'utf8')).toBe('手写备注');

    const victim = join(dir, 'unrelated');
    await writeFile(victim, markdown);
    await rm(savedFile);
    await symlink(victim, savedFile);
    await service.reconcile('x');
    expect(service.errorFor('x')).toContain('不会覆盖');
    expect(await readFile(victim, 'utf8')).toBe(markdown);
    expect(await readdir(dir)).toEqual(expect.arrayContaining([basename(savedFile), 'unrelated']));

    await rm(savedFile);
    await service.reconcile('x');
    expect(service.errorFor('x')).toBeUndefined();
    expect(await readFile(savedFile, 'utf8')).toBe(markdown);
  });

  it('历史文件冲突不会阻止保存后续版本', async () => {
    const state = makeState();
    const options = { directory: () => dir, state: () => state };
    await createRequirementDocumentSaver(options).reconcile('x');
    const colliding = join(dir, (await readdir(dir))[0]);
    await writeFile(colliding, '用户自己的历史内容');
    decideDocument(state, approved, '1', '# 已验收');

    const service = createRequirementDocumentSaver(options);
    await service.reconcile('x');
    const latest = (await readdir(dir)).find((file) => file.includes('已验收'));
    expect(latest).toBeDefined();
    expect(await readFile(join(dir, latest ?? ''), 'utf8')).toBe('# 已验收');
    expect(await readFile(colliding, 'utf8')).toBe('用户自己的历史内容');
    expect(service.errorFor('x')).toContain('不会覆盖');
  });

  it('人工提交的当前候选无需等待验收即可落盘，验收写独立版本', async () => {
    const state = makeState();
    state.artifacts = state.artifacts.slice(0, 1);
    decideDocument(state, approved, '1', '# 人工提交的需求', false);
    state.artifacts.shift(); // This path has no Agent-produced draft.
    const saver = createRequirementDocumentSaver({ directory: () => dir, state: () => state });
    await saver.reconcile('x');
    const before = await readdir(dir);
    expect(before).toHaveLength(1);
    expect(before[0]).toContain('待验收');

    const { id, nodeId } = state.deliveries[0];
    state.decisions.push({
      deliveryId: id,
      nodeId,
      ownerId: 'owner',
      kind: 'accepted',
      note: '确认',
      createdAt: '2026-11-29',
    });
    await saver.reconcile('x');
    const after = await readdir(dir);
    expect(after).toHaveLength(2);
    const accepted = after.find((file) => file.includes('已验收'));
    expect(accepted).toBeDefined();
    expect(await readFile(join(dir, accepted ?? ''), 'utf8')).toBe('# 人工提交的需求');
    expect(await readFile(join(dir, before[0]), 'utf8')).toBe('# 人工提交的需求');
  });

  it('选择非目录失败不清掉待保存制品，换目录正常补写', async () => {
    let path = join(dir, 'file');
    await writeFile(path, '');
    const saver = createRequirementDocumentSaver({ directory: () => path, state: makeState });
    await saver.reconcile('x');
    expect(saver.errorFor('x')).toContain('不是文件夹');
    path = join(dir, 'docs');
    await mkdir(path);
    await saver.reconcile('x');
    expect(saver.errorFor('x')).toBeUndefined();
    expect(await readdir(path)).toHaveLength(1);
  });
});
