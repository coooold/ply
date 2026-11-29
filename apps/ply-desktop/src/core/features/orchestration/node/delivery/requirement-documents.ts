import { createHash, randomUUID } from 'node:crypto';
import { constants, type Stats } from 'node:fs';
import { link, lstat, mkdir, open, realpath, unlink } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { KeyedMutex } from '@ply/shared/concurrency';
import type { Ref } from '../../api/plugins/protocol';
import {
  REQUIREMENT_ANALYSIS_DRAFT_KIND,
  requirementAnalysisDraftSchema,
  requirementDocumentSchema,
} from '../../api/plugins/schemas';
import { refKey, type WorkflowState } from '../../api/workflow-state';
import { requirementDocumentsDirectorySchema } from '../../contributions/settings';
import { REQUIREMENT_ANALYSIS_VERSION } from '../../plugins/builtin/requirements/manifest';

type SaveVersion = {
  ref: Ref;
  phase: '草稿' | '待验收' | '已验收';
  title: string;
  markdown: string;
};

class DocumentSaveError extends Error {}

function hasCode(error: unknown, code: string) {
  return error instanceof Error && 'code' in error && error.code === code;
}

async function statIfPresent(path: string): Promise<Stats | undefined> {
  try {
    return await lstat(path);
  } catch (error) {
    if (!hasCode(error, 'ENOENT')) throw error;
  }
}

async function assertOutsideGit(directory: string) {
  for (let current = directory; ; current = dirname(current)) {
    // A regular checkout stores metadata in a directory; linked worktrees and
    // submodules use a .git file. Also reject a bare Git metadata directory.
    if (
      (await statIfPresent(join(current, '.git'))) ||
      ((await statIfPresent(join(current, 'HEAD'))) &&
        (await statIfPresent(join(current, 'objects'))) &&
        (await statIfPresent(join(current, 'refs'))))
    ) {
      throw new DocumentSaveError('请选择 Git 仓库或工作树之外的保存目录。');
    }
    if (current === dirname(current)) break;
  }
}

async function prepareDirectory(input: string): Promise<{ path: string; stat: Stats }> {
  const path = resolve(requirementDocumentsDirectorySchema.parse(input));
  let ancestor = path;
  while (!(await statIfPresent(ancestor))) ancestor = dirname(ancestor);

  // Canonicalize before checking: a selected symlink may target a repository
  // even though the path visible in the picker is elsewhere.
  let current = await realpath(ancestor);
  if (!(await lstat(current)).isDirectory())
    throw new DocumentSaveError('设置的保存目录不是文件夹。');
  await assertOutsideGit(current);
  const suffix = relative(ancestor, path);
  for (const segment of suffix ? suffix.split(sep) : []) {
    const next = join(current, segment);
    await mkdir(next, { mode: 0o700 }).catch((error: unknown) => {
      if (!hasCode(error, 'EEXIST')) throw error;
    });
    if (!(await lstat(next)).isDirectory() || (await realpath(next)) !== next)
      throw new DocumentSaveError('保存目录在操作期间被替换，请重新选择。');
    current = next;
  }
  await assertOutsideGit(current);
  return { path: current, stat: await lstat(current) };
}

async function assertUnchanged({ path, stat }: Awaited<ReturnType<typeof prepareDirectory>>) {
  const current = await lstat(path);
  if (
    !current.isDirectory() ||
    current.dev !== stat.dev ||
    current.ino !== stat.ino ||
    (await realpath(path)) !== path
  ) {
    throw new DocumentSaveError('保存目录在操作期间被替换，请重新选择。');
  }
}

function hash(value: string) {
  return createHash('sha256').update(value).digest('hex');
}

function documentName(id: string, { ref, phase, title }: SaveVersion) {
  const label = title
    .normalize('NFC')
    .replace(/[^\p{L}\p{N}_-]+/gu, '-')
    .replace(/^-+|-+$/gu, '');
  const short = Array.from(label).slice(0, 36).join('').replace(/-+$/u, '') || '需求';
  return `${short}-${hash(id).slice(0, 16)}-${phase}-${hash(refKey(ref)).slice(0, 24)}.md`;
}

function documentVersions(state: WorkflowState): SaveVersion[] {
  const requirementNodes = new Set(
    state.template.nodes
      .filter(
        ({ type, version }) =>
          type === 'ply.requirements' && version === REQUIREMENT_ANALYSIS_VERSION
      )
      .map(({ id }) => id)
  );
  const requirementAttempts = new Set(
    state.attempts.filter(({ nodeId }) => requirementNodes.has(nodeId)).map(({ id }) => id)
  );
  const decisions = new Map(state.decisions.map(({ deliveryId, kind }) => [deliveryId, kind]));
  const deliveryPhases = new Map<string, '待验收' | '已验收'>();
  for (const { id, nodeId, check, outputs } of state.deliveries) {
    if (!requirementNodes.has(nodeId)) continue;
    const decision = decisions.get(id);
    // Accepted refs remain exportable after rollback or supersession. An
    // unaccepted file is a snapshot only of the currently selected candidate.
    const phase =
      decision === 'accepted'
        ? '已验收'
        : !decision && check === 'pass' && state.selected[nodeId] === id
          ? '待验收'
          : null;
    if (!phase) continue;
    for (const ref of Object.values(outputs).flat()) {
      if (ref.kind !== 'requirement.doc') continue;
      const key = refKey(ref);
      if (phase === '已验收' || !deliveryPhases.has(key)) deliveryPhases.set(key, phase);
    }
  }

  const versions: SaveVersion[] = [];
  for (const artifact of state.artifacts) {
    const { ref, attemptId, value } = artifact;
    if (
      ref.kind === REQUIREMENT_ANALYSIS_DRAFT_KIND &&
      attemptId &&
      requirementAttempts.has(attemptId)
    ) {
      const draft = requirementAnalysisDraftSchema.parse(value);
      versions.push({ ref, phase: '草稿', title: draft.title, markdown: draft.markdown });
    } else if (ref.kind === 'requirement.doc') {
      const phase = deliveryPhases.get(refKey(ref));
      if (!phase) continue;
      const document = requirementDocumentSchema.parse(value);
      if (document.markdown)
        versions.push({ ref, phase, title: document.title, markdown: document.markdown });
    }
  }
  return versions;
}

async function alreadySaved(destination: string, text: Buffer): Promise<boolean> {
  const existing = await statIfPresent(destination);
  if (!existing) return false;
  if (existing.isFile() && existing.size === text.length) {
    const file = await open(
      destination,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
    );
    try {
      const declared = await file.stat();
      if (declared.isFile() && declared.size === text.length) {
        const current = Buffer.alloc(text.length + 1);
        const { bytesRead } = await file.read(current, 0, current.length, 0);
        if (bytesRead === text.length && current.subarray(0, bytesRead).equals(text)) return true;
      }
    } finally {
      await file.close();
    }
  }
  throw new DocumentSaveError(
    `下列文件已存在，但与当前版本内容不一致；不会覆盖。请移走文件或更换保存目录：${destination}`
  );
}

async function writeVersion(
  directory: Awaited<ReturnType<typeof prepareDirectory>>,
  id: string,
  version: SaveVersion
) {
  const text = Buffer.from(version.markdown, 'utf8');
  const target = join(directory.path, documentName(id, version));
  await assertUnchanged(directory);
  if (await alreadySaved(target, text)) return;

  const temporary = join(directory.path, `.ply-document-${randomUUID()}.tmp`);
  const file = await open(temporary, 'wx', 0o600);
  try {
    try {
      await file.writeFile(text);
      await file.sync();
    } finally {
      await file.close();
    }
    await assertUnchanged(directory);
    await assertOutsideGit(directory.path);
    // A same-directory hard link publishes complete bytes without replacing
    // another desktop process's result, a user file, or a symlink.
    try {
      await link(temporary, target);
    } catch (error) {
      if (!hasCode(error, 'EEXIST') || !(await alreadySaved(target, text))) throw error;
    }
  } finally {
    await assertUnchanged(directory);
    await unlink(temporary);
  }
}

export function createRequirementDocumentSaver(options: {
  directory: () => string;
  state: (id: string) => WorkflowState | null | undefined;
}) {
  const mutex = new KeyedMutex();
  const errors = new Map<string, string>();
  const saved = new Map<string, { directory: string; versions: Set<string> }>();

  return {
    errorFor(id: string) {
      return errors.get(id);
    },
    async reconcile(id: string): Promise<void> {
      await mutex.runExclusive(id, async () => {
        try {
          const state = options.state(id);
          if (!state) return;
          const versions = documentVersions(state);
          if (!versions.length) return;
          const directory = options.directory();
          const existing = saved.get(id);
          const memo =
            existing?.directory === directory
              ? existing
              : { directory, versions: new Set<string>() };
          const pending = versions.filter(
            (version) => !memo.versions.has(documentName(id, version))
          );
          if (pending.length) {
            const root = await prepareDirectory(directory);
            // Bound the cache. The files themselves are the durable receipts;
            // after a restart or eviction, identical files are matched, not rewritten.
            saved.delete(id);
            saved.set(id, memo);
            if (saved.size > 128) {
              const oldest = saved.keys().next().value;
              if (oldest !== undefined) saved.delete(oldest);
            }
            const failures: unknown[] = [];
            for (const version of pending) {
              try {
                await writeVersion(root, id, version);
                memo.versions.add(documentName(id, version));
              } catch (error) {
                // A hand-edited older file must not prevent the next revision
                // from being written. Keep each failed revision pending.
                failures.push(error);
              }
            }
            if (failures.length) throw failures[0];
          }
          errors.delete(id);
        } catch (error) {
          errors.set(
            id,
            error instanceof DocumentSaveError
              ? error.message
              : '无法将 Markdown 写入设置中的保存目录。请检查目录是否存在且可写，或更换保存目录后重试。'
          );
        }
      });
    },
  };
}
