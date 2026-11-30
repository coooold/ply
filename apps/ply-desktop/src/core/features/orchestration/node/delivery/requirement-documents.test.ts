import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  realpath,
  rename,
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
  REQUIREMENT_ANALYSIS_FORM_KIND,
  requirementAnalysisDraftSchema,
  type RequirementQualityReview,
} from '../../api/plugins/schemas';
import type { WorkflowState } from '../../api/workflow-state';
import {
  REQUIREMENT_ANALYSIS_VERSION,
  REQUIREMENT_QUALITY_VERSION,
} from '../../plugins/builtin/requirements/manifest';
import { createWorkflowState } from '../engine/engine';
import { createRequirementDocumentSaver } from './requirement-documents';

const brief = { ...schemaRef('requirement.brief'), id: 'brief', revision: '1' };
const draft = { ...schemaRef(REQUIREMENT_ANALYSIS_DRAFT_KIND), id: 'draft', revision: '1' };
const otherDraft = { ...draft, revision: '2' };
const approved = { ...schemaRef('requirement.doc'), id: 'approved', revision: '1' };
const notApproved = { ...approved, revision: '2' };
const markdown = '# 背景\n\n```mermaid\ngraph LR\nA --> B\n```\n';
const markdownFiles = async (directory: string) =>
  (await readdir(directory)).filter((name) => !name.startsWith('.') && name.endsWith('.md'));

function makeState(
  requirementAnalysisVersion:
    | typeof REQUIREMENT_ANALYSIS_VERSION
    | typeof REQUIREMENT_QUALITY_VERSION = REQUIREMENT_ANALYSIS_VERSION
): WorkflowState {
  const state = createWorkflowState(
    lockTemplate(
      createBuiltinRegistry(),
      bindRequirement(createDefaultTemplate('independent', { requirementAnalysisVersion }), brief)
    ),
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

function showDraft(
  state: WorkflowState,
  version: string,
  body: string,
  published = true,
  qualityReview?: RequirementQualityReview
) {
  const attempt = state.attempts[0];
  const checkpoint = {
    ...schemaRef('checkpoint.requirements-analysis'),
    id: 'form',
    revision: version,
  };
  const suggestion = {
    ...requirementAnalysisDraftSchema.parse(state.artifacts[0].value),
    title: '订单更新 ' + version,
    markdown: body,
  };
  if (published) {
    state.artifacts.push({
      ref: { ...draft, revision: version },
      attemptId: attempt.id,
      value: suggestion,
    });
  }
  state.artifacts.push({
    ref: checkpoint,
    attemptId: attempt.id,
    value: {
      documentInstructions: '',
      round: 0,
      canRevise: true,
      suggestion,
      ...(qualityReview && { qualityReview, qualityReviewAttempted: true }),
    },
  });
  state.active[attempt.nodeId] = attempt.id;
  attempt.status = 'waiting';
  attempt.waiting = {
    checkpoint,
    reason: '编辑需求',
    request: { kind: 'form', id: version, schema: schemaRef(REQUIREMENT_ANALYSIS_FORM_KIND) },
  };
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
    const files = await markdownFiles(destination);
    expect(files).toHaveLength(5);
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
    expect(await markdownFiles(destination)).toEqual(files);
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
    const options = { directory: () => dir, state: () => makeState() };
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
    const before = await markdownFiles(dir);
    expect(before).toHaveLength(2);
    const awaiting = before.find((file) => file.includes('待验收'));
    expect(awaiting).toBeDefined();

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
    const after = await markdownFiles(dir);
    expect(after).toHaveLength(3);
    const accepted = after.find((file) => file.includes('已验收'));
    expect(accepted).toBeDefined();
    expect(await readFile(join(dir, accepted ?? ''), 'utf8')).toBe('# 人工提交的需求');
    expect(await readFile(join(dir, awaiting ?? ''), 'utf8')).toBe('# 人工提交的需求');
  });

  it('首稿、人工保存、Agent 修订与验收都更新同一路径，原历史内容不变', async () => {
    const state = makeState();
    const options = { directory: () => dir, state: () => state };
    const service = createRequirementDocumentSaver(options);
    showDraft(state, 'first', '# 第一版');
    await service.reconcile('x');
    const working = service.workingPathFor('x');
    expect(working).toBeDefined();
    expect(await readFile(working ?? '', 'utf8')).toBe('# 第一版');
    const firstExport = (await markdownFiles(dir)).find(
      (file) => file.includes('-草稿-') && file.includes('订单更新-first')
    );
    expect(firstExport).toBeDefined();

    showDraft(state, 'manual', '# 手工保存');
    await service.reconcile('x');
    expect(service.workingPathFor('x')).toBe(working);
    expect(await readFile(working ?? '', 'utf8')).toBe('# 手工保存');

    const restarted = createRequirementDocumentSaver(options);
    showDraft(state, 'agent', '# Agent 按澄清修改');
    await restarted.reconcile('x');
    expect(restarted.workingPathFor('x')).toBe(working);
    expect(await readFile(working ?? '', 'utf8')).toBe('# Agent 按澄清修改');
    expect(await readFile(join(dir, firstExport ?? ''), 'utf8')).toBe('# 第一版');

    decideDocument(state, approved, 'approved-first', '# 验收定稿', false);
    await restarted.reconcile('x');
    expect(restarted.workingPathFor('x')).toBe(working);
    expect(await readFile(working ?? '', 'utf8')).toBe('# 验收定稿');
    expect((await markdownFiles(dir)).filter((file) => file.endsWith('-工作稿.md'))).toHaveLength(
      1
    );
  });

  it('未保存编辑、运行中或结束后迟到的稿件不会覆盖已落盘工作稿', async () => {
    const state = makeState();
    const service = createRequirementDocumentSaver({ directory: () => dir, state: () => state });
    showDraft(state, 'checked', '# 先前确认');
    await service.reconcile('x');
    const working = service.workingPathFor('x');
    const waiting = state.attempts[0].waiting;
    showDraft(state, 'preview', '# 只在编辑器里预览', false);
    await service.reconcile('x');
    expect(await readFile(working ?? '', 'utf8')).toBe('# 先前确认');

    showDraft(state, 'late', '# 作业迟到');
    const attempt = state.attempts[0];
    attempt.waiting = waiting; // The handler published, but the new waiting checkpoint was never committed.
    await service.reconcile('x');
    attempt.status = 'cancelled';
    await service.reconcile('x');
    expect(await readFile(working ?? '', 'utf8')).toBe('# 先前确认');
  });

  it('重启后仍保护外部编辑；移走冲突文件后可以在原路径恢复', async () => {
    const state = makeState();
    const options = { directory: () => dir, state: () => state };
    const service = createRequirementDocumentSaver(options);
    showDraft(state, 'oldest', '# 旧版本');
    await service.reconcile('x');
    const working = service.workingPathFor('x') ?? '';
    showDraft(state, 'checked', '# 应用更新后的版本');
    await service.reconcile('x');
    await writeFile(working, '# 旧版本'); // Even an exact historical draft can be a user's edit.
    showDraft(state, 'next', '# Agent 之后的修改');
    const restarted = createRequirementDocumentSaver(options);
    await restarted.reconcile('x');
    expect(restarted.errorFor('x')).toContain('工作稿已被外部修改');
    expect(await readFile(working, 'utf8')).toBe('# 旧版本');
    await rename(working, join(dir, '我的编辑.md'));
    await restarted.reconcile('x');
    expect(restarted.errorFor('x')).toBeUndefined();
    expect(restarted.workingPathFor('x')).toBe(working);
    expect(await readFile(working, 'utf8')).toBe('# Agent 之后的修改');
    expect(await readFile(join(dir, '我的编辑.md'), 'utf8')).toBe('# 旧版本');
  });

  it('稳定路径被符号链接替换时保留链接与目标文件', async () => {
    const state = makeState();
    const options = { directory: () => dir, state: () => state };
    const service = createRequirementDocumentSaver(options);
    showDraft(state, 'first', '# 初稿');
    await service.reconcile('x');
    const working = service.workingPathFor('x') ?? '';
    const otherFile = join(dir, '用户的文件.md');
    await writeFile(otherFile, '# 初稿');
    await rm(working);
    await symlink(otherFile, working);
    showDraft(state, 'next', '# 改稿');
    await service.reconcile('x');
    expect(service.errorFor('x')).toContain('不会覆盖');
    expect(await realpath(working)).toBe(otherFile);
    expect(await readFile(otherFile, 'utf8')).toBe('# 初稿');
  });

  it('外部编辑器持有旧 inode 并延迟写入时，内容保留在私有恢复副本', async () => {
    const state = makeState();
    const options = { directory: () => dir, state: () => state };
    const service = createRequirementDocumentSaver(options);
    showDraft(state, 'early', '# 初稿');
    await service.reconcile('x');
    const working = service.workingPathFor('x') ?? '';
    const editor = await open(working, 'r+');
    try {
      const original = await editor.stat();
      showDraft(state, 'agent', '# Agent 更新');
      await service.reconcile('x');
      expect(service.errorFor('x')).toBeUndefined();
      await editor.truncate(0);
      await editor.writeFile('# 编辑器稍后写到旧句柄的内容');
      const filename = (await readdir(dir)).find((name) => name.endsWith('.previous.md')) ?? '';
      const backup = await open(join(dir, filename), 'r');
      try {
        const retained = await backup.stat();
        expect(retained.ino).toBe(original.ino);
        expect(retained.dev).toBe(original.dev);
        expect(await backup.readFile('utf8')).toBe('# 编辑器稍后写到旧句柄的内容');
      } finally {
        await backup.close();
      }
      expect(await readFile(working, 'utf8')).toBe('# Agent 更新');
      const exported =
        (await markdownFiles(dir)).find((name) => name.includes('订单更新-early')) ?? '';
      expect(await readFile(join(dir, exported), 'utf8')).toBe('# 初稿');
    } finally {
      await editor.close();
    }
  });

  it('落盘间隙已换成下一版时跳过旧结果，下次只发布当前稿', async () => {
    const older = makeState();
    showDraft(older, 'old', '# 已过期的稿件');
    const newer = structuredClone(older);
    showDraft(newer, 'new', '# 当前稿件');
    let first = true;
    const service = createRequirementDocumentSaver({
      directory: () => dir,
      state() {
        if (!first) return newer;
        first = false;
        return older;
      },
    });
    await service.reconcile('x');
    expect(service.workingPathFor('x')).toBeUndefined();
    await service.reconcile('x');
    expect(await readFile(service.workingPathFor('x') ?? '', 'utf8')).toBe('# 当前稿件');
  });

  it('工作稿替换中断后由新实例恢复，旧签收记录不倒灌到工作稿', async () => {
    const state = makeState();
    const options = { directory: () => dir, state: () => state };
    const service = createRequirementDocumentSaver(options);
    decideDocument(state, approved, 'approved', '# 旧版已验收');
    showDraft(state, 'latest', '# 最新一稿');
    await service.reconcile('x');
    const working = service.workingPathFor('x') ?? '';
    const journal = join(dir, (await readdir(dir)).find((name) => name.endsWith('.json')) ?? '');
    const receipt = JSON.parse(await readFile(journal, 'utf8')) as Record<string, unknown>;
    const suffix = randomUUID();
    const backup = join(dir, `.ply-working-${suffix}.previous.md`);
    showDraft(state, 'new', '# 作业更新稿');
    const index = state.artifacts.length - 2;
    const hash = createHash('sha256').update('# 作业更新稿').digest('hex');
    await writeFile(
      journal,
      JSON.stringify({ ...receipt, pending: { index, hash, backup: suffix } })
    );
    await rename(working, backup);
    const restarted = createRequirementDocumentSaver(options);
    const attempt = state.attempts[0];
    const selected = state.selected[attempt.nodeId];
    delete state.selected[attempt.nodeId];
    attempt.status = 'cancelled';
    await restarted.reconcile('x');
    expect(restarted.errorFor('x')).toBeUndefined();
    expect(await readFile(working, 'utf8')).toBe('# 最新一稿');
    expect(await readFile(backup, 'utf8')).toBe('# 最新一稿');

    attempt.status = 'waiting';
    state.selected[attempt.nodeId] = selected;
    await restarted.reconcile('x');
    expect(restarted.errorFor('x')).toBeUndefined();
    expect(await readFile(working, 'utf8')).toBe('# 作业更新稿');
    expect(await readFile(backup, 'utf8')).toBe('# 最新一稿');

    attempt.status = 'cancelled'; // A historical rollback can leave only an older signed reference.
    await restarted.reconcile('x');
    expect(await readFile(working, 'utf8')).toBe('# 作业更新稿');
  });

  it('验收报告不写入工作稿或快照；签收时按制品身份另存纯正文', async () => {
    const id = '../订单/示例Aa:%🧪';
    const state = makeState(REQUIREMENT_QUALITY_VERSION);
    const options = { directory: () => dir, state: () => state };
    const saver = createRequirementDocumentSaver(options);
    const failure: RequirementQualityReview = {
      rules: ['覆盖支付失败场景'],
      result: {
        summary: '场景未覆盖',
        checks: [
          {
            ruleIndex: 0,
            passed: false,
            score: 30,
            evidence: '没有失败处理',
            suggestion: '补写异常处理',
          },
        ],
      },
    };
    const raw = '# 当前工作稿';
    showDraft(state, 'quality-fail', raw, true, failure);
    const failedIndex = state.artifacts.length - 2;
    await saver.reconcile(id);
    expect(saver.errorFor(id)).toBeUndefined();
    const working = saver.workingPathFor(id) ?? '';
    const identity = basename(working).match(/^需求-(v3-([\da-f]+))-工作稿\.md$/u);
    expect(identity).toBeDefined();
    expect(Buffer.from(identity?.[2] ?? '', 'hex').toString('utf16le')).toBe(id);
    expect(await readFile(working, 'utf8')).toBe(raw);
    const qualityDraft = join(dir, `需求-${identity?.[1]}-草稿-${failedIndex}.md`);
    expect(await readFile(qualityDraft, 'utf8')).toBe(raw);
    const receiptPath = join(dir, `.ply-working-${identity?.[1]}.json`);
    expect(JSON.parse(await readFile(receiptPath, 'utf8'))).toEqual({
      version: 2,
      current: { index: failedIndex },
    });

    const accepted = '# 支付失败后保留订单';
    const pass: RequirementQualityReview = {
      rules: failure.rules,
      result: {
        summary: '场景已覆盖',
        checks: [{ ruleIndex: 0, passed: true, score: 100, evidence: '支付失败后保留订单' }],
        goals: ['支付失败后保留订单'],
        successCriteria: ['支付失败后保留订单'],
        outOfScope: [],
      },
    };
    showDraft(state, 'quality-pass', accepted, true, pass);
    await saver.reconcile(id);
    expect(saver.workingPathFor(id)).toBe(working);
    expect(await readFile(working, 'utf8')).toBe(accepted);
    const awaitingFiles = await markdownFiles(dir);
    expect(awaitingFiles.every((file) => !file.includes('-待验收-'))).toBe(true);

    decideDocument(state, approved, 'quality-pass', accepted);
    const acceptedIndex = state.artifacts.length - 1;
    const acceptedName = `需求-${identity?.[1]}-已验收-${acceptedIndex}.md`;
    const restarted = createRequirementDocumentSaver(options);
    await restarted.reconcile(id);
    expect(restarted.errorFor(id)).toBeUndefined();
    expect(restarted.workingPathFor(id)).toBe(working);
    expect(await markdownFiles(dir)).toHaveLength(awaitingFiles.length + 1);
    expect(await readFile(join(dir, acceptedName), 'utf8')).toBe(accepted);
    expect(JSON.parse(await readFile(receiptPath, 'utf8'))).toEqual({
      version: 2,
      current: { index: acceptedIndex },
    });
    expect(await readFile(qualityDraft, 'utf8')).toBe(raw);
  });

  it('v3 重启后从不可变制品逐字节核对，外部改成完全相同的旧稿也不覆盖', async () => {
    const id = randomUUID();
    const state = makeState(REQUIREMENT_QUALITY_VERSION);
    const options = { directory: () => dir, state: () => state };
    const saver = createRequirementDocumentSaver(options);
    showDraft(state, 'early', '# 最早一稿');
    await saver.reconcile(id);
    const working = saver.workingPathFor(id) ?? '';
    showDraft(state, 'newer', '# 应用新版');
    await saver.reconcile(id);
    await writeFile(working, '# 最早一稿');
    showDraft(state, 'next', '# 后续新版');
    const restarted = createRequirementDocumentSaver(options);
    await restarted.reconcile(id);
    expect(restarted.errorFor(id)).toContain('不会覆盖');
    expect(await readFile(working, 'utf8')).toBe('# 最早一稿');
    await rename(working, join(dir, '我的备份.md'));
    await restarted.reconcile(id);
    expect(restarted.errorFor(id)).toBeUndefined();
    expect(await readFile(working, 'utf8')).toBe('# 后续新版');
  });

  it('v3 在发布中断后按索引恢复工作稿，保留已移出的旧文件', async () => {
    const id = randomUUID();
    const state = makeState(REQUIREMENT_QUALITY_VERSION);
    const options = { directory: () => dir, state: () => state };
    const saver = createRequirementDocumentSaver(options);
    showDraft(state, 'original', '# 需保护的当前稿');
    await saver.reconcile(id);
    const working = saver.workingPathFor(id) ?? '';
    const identity = basename(working).replace(/^需求-|-工作稿\.md$/gu, '');
    const journal = join(dir, `.ply-working-${identity}.json`);
    const receipt = JSON.parse(await readFile(journal, 'utf8')) as Record<string, unknown>;
    const backupId = randomUUID();
    const backup = join(dir, `.ply-working-${identity}-${backupId}.previous.md`);
    showDraft(state, 'pending', '# 中断的更新');
    const index = state.artifacts.length - 2;
    await writeFile(journal, JSON.stringify({ ...receipt, pending: { index, backup: backupId } }));
    await rename(working, backup);
    state.attempts[0].status = 'cancelled';
    const restarted = createRequirementDocumentSaver(options);
    await restarted.reconcile(id);
    expect(restarted.errorFor(id)).toBeUndefined();
    expect(await readFile(working, 'utf8')).toBe('# 需保护的当前稿');
    expect(await readFile(backup, 'utf8')).toBe('# 需保护的当前稿');
    expect(JSON.parse(await readFile(journal, 'utf8'))).toEqual(receipt);

    state.attempts[0].status = 'waiting';
    await restarted.reconcile(id);
    expect(restarted.errorFor(id)).toBeUndefined();
    expect(await readFile(working, 'utf8')).toBe('# 中断的更新');
    expect(JSON.parse(await readFile(journal, 'utf8'))).toEqual({ version: 2, current: { index } });
  });

  it('选择非目录失败不清掉待保存制品，换目录正常补写', async () => {
    let path = join(dir, 'file');
    await writeFile(path, '');
    const saver = createRequirementDocumentSaver({
      directory: () => path,
      state: () => makeState(),
    });
    await saver.reconcile('x');
    expect(saver.errorFor('x')).toContain('不是文件夹');
    path = join(dir, 'docs');
    await mkdir(path);
    await saver.reconcile('x');
    expect(saver.errorFor('x')).toBeUndefined();
    expect(await readdir(path)).toHaveLength(1);
  });
});
