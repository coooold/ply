import { createHash, randomUUID } from 'node:crypto';
import { constants, type Stats } from 'node:fs';
import { link, lstat, mkdir, open, realpath, rename, unlink } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { KeyedMutex } from '@ply/shared/concurrency';
import { z } from 'zod';
import type { Ref } from '../../api/plugins/protocol';
import {
  REQUIREMENT_ANALYSIS_DRAFT_KIND,
  requirementAnalysisCheckpointSchema,
  requirementAnalysisDraftSchema,
  requirementDocumentSchema,
} from '../../api/plugins/schemas';
import {
  activeWorkflowAttempt,
  refKey,
  selectedWorkflowDelivery,
  type WorkflowState,
} from '../../api/workflow-state';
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

function hash(value: string | Buffer) {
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

function requirementNodes(state: WorkflowState) {
  return state.template.nodes.filter(
    ({ type, version }) => type === 'ply.requirements' && version === REQUIREMENT_ANALYSIS_VERSION
  );
}

function documentVersions(state: WorkflowState): SaveVersion[] {
  const nodeIds = new Set(requirementNodes(state).map(({ id }) => id));
  const requirementAttempts = new Set(
    state.attempts.filter(({ nodeId }) => nodeIds.has(nodeId)).map(({ id }) => id)
  );
  const decisions = new Map(state.decisions.map(({ deliveryId, kind }) => [deliveryId, kind]));
  const deliveryPhases = new Map<string, '待验收' | '已验收'>();
  for (const { id, nodeId, check, outputs } of state.deliveries) {
    if (!nodeIds.has(nodeId)) continue;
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

type WorkingCopy = { index: number; markdown: string };

function workingCopy(state: WorkflowState): WorkingCopy | undefined {
  const candidates: WorkingCopy[] = [];
  const indexOf = (ref: Ref) =>
    state.artifacts.findIndex((item) => refKey(item.ref) === refKey(ref));
  for (const { id } of requirementNodes(state)) {
    const delivery = selectedWorkflowDelivery(state, id);
    const formal = delivery?.check === 'pass' && delivery.outputs.document?.[0];
    if (
      formal &&
      !state.decisions.some((item) => item.deliveryId === delivery.id && item.kind === 'returned')
    ) {
      const index = indexOf(formal);
      const document = requirementDocumentSchema.safeParse(state.artifacts[index]?.value).data;
      if (document?.markdown) candidates.push({ index, markdown: document.markdown });
    }

    const attempt = activeWorkflowAttempt(state, id);
    if (attempt?.status !== 'waiting' || !attempt.waiting) continue;
    const checkpoint = requirementAnalysisCheckpointSchema.safeParse(
      state.artifacts[indexOf(attempt.waiting.checkpoint)]?.value
    ).data;
    if (!checkpoint?.suggestion) continue;
    // Publishing an artifact alone does not commit the handler result. Match
    // the committed checkpoint, not a late output or unsaved changes passed to the Agent.
    for (let index = state.artifacts.length - 1; index >= 0; index--) {
      const { ref, value, attemptId } = state.artifacts[index];
      if (
        attemptId === attempt.id &&
        ref.kind === REQUIREMENT_ANALYSIS_DRAFT_KIND &&
        isDeepStrictEqual(
          requirementAnalysisDraftSchema.safeParse(value).data,
          checkpoint.suggestion
        )
      ) {
        candidates.push({ index, markdown: checkpoint.suggestion.markdown });
        break;
      }
    }
  }
  return candidates.sort((a, b) => b.index - a.index)[0];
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

async function stagedWrite(
  directory: Awaited<ReturnType<typeof prepareDirectory>>,
  text: Buffer,
  publish: (temporary: string) => Promise<void>
) {
  await assertUnchanged(directory);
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
    await publish(temporary);
  } finally {
    await assertUnchanged(directory);
    await unlink(temporary).catch((error: unknown) => {
      if (!hasCode(error, 'ENOENT')) throw error;
    });
  }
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
  await stagedWrite(directory, text, async (temporary) => {
    // A same-directory hard link publishes complete bytes without replacing a user file or symlink.
    try {
      await link(temporary, target);
    } catch (error) {
      if (!hasCode(error, 'EEXIST') || !(await alreadySaved(target, text))) throw error;
    }
  });
}

const stampSchema = z.strictObject({
  index: z.number().int().nonnegative(),
  hash: z.hex().length(64),
});
const receiptSchema = z.strictObject({
  version: z.literal(1),
  current: stampSchema.optional(),
  pending: stampSchema.extend({ backup: z.uuid() }).optional(),
});
type WorkingReceipt = z.infer<typeof receiptSchema>;

function workingName(id: string) {
  // Titles are editable; only the immutable requirement identity owns this file.
  return `需求-${hash(id).slice(0, 16)}-工作稿.md`;
}

function workingConflict(path: string) {
  return new DocumentSaveError(
    `工作稿已被外部修改或替换，不会覆盖。请先将文件另存或移走，再重试保存：${path}`
  );
}

async function readWorkingFile(path: string, limit: number) {
  const existing = await statIfPresent(path);
  if (!existing) return undefined;
  if (!existing.isFile() || existing.size > limit) throw workingConflict(path);
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (
      !stat.isFile() ||
      stat.ino !== existing.ino ||
      stat.dev !== existing.dev ||
      stat.size > limit
    )
      throw workingConflict(path);
    const bytes = Buffer.alloc(stat.size + 1);
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
    const latest = await file.stat();
    if (
      bytesRead !== stat.size ||
      latest.mtimeMs !== stat.mtimeMs ||
      latest.ctimeMs !== stat.ctimeMs
    )
      throw workingConflict(path);
    return bytes.subarray(0, bytesRead);
  } finally {
    await file.close();
  }
}

async function writeWorkingCopy(
  directory: Awaited<ReturnType<typeof prepareDirectory>>,
  id: string,
  copy: WorkingCopy | undefined,
  isCurrent: () => boolean
) {
  const target = join(directory.path, workingName(id));
  const journal = join(directory.path, `.ply-working-${hash(id).slice(0, 16)}.json`);
  const limit = 512_000; // 128k UTF-16 code units in the Markdown schema.
  const digestAt = async (path: string) => {
    const bytes = await readWorkingFile(path, limit);
    return bytes && hash(bytes);
  };
  let receipt: WorkingReceipt = { version: 1 };
  const originalReceipt = await readWorkingFile(journal, 2048);
  if (originalReceipt) {
    try {
      receipt = receiptSchema.parse(JSON.parse(originalReceipt.toString('utf8')));
    } catch {
      throw workingConflict(journal);
    }
  }
  let lastReceipt = originalReceipt;
  async function saveReceipt(next: WorkingReceipt) {
    const bytes = Buffer.from(JSON.stringify(next));
    await stagedWrite(directory, bytes, async (temporary) => {
      const current = await readWorkingFile(journal, 2048);
      if (current ? !lastReceipt?.equals(current) : lastReceipt) throw workingConflict(journal);
      if (lastReceipt) await rename(temporary, journal);
      else await link(temporary, journal);
    });
    lastReceipt = bytes;
    receipt = next;
  }
  const backupFor = (suffix: string) => join(directory.path, `.ply-working-${suffix}.previous.md`);
  const restore = async (backup: string) => {
    await assertUnchanged(directory);
    await assertOutsideGit(directory.path);
    try {
      await link(backup, target);
    } catch (error) {
      // Another program may have recreated the original path. Retain both.
      if (hasCode(error, 'EEXIST')) throw workingConflict(backup);
      throw error;
    }
    // Keep the private link even after restoring. An external editor may still
    // hold the old inode independently of the current directory entry.
  };

  await assertUnchanged(directory);
  let targetHash = await digestAt(target);
  if (receipt.pending) {
    const { backup: suffix, ...pending } = receipt.pending;
    const backup = backupFor(suffix);
    const locked = await statIfPresent(backup);
    // Resume an interrupted publish without discarding an external edit captured in the backup.
    if (targetHash === pending.hash) {
      if (locked && (await digestAt(backup)) !== receipt.current?.hash)
        throw workingConflict(backup);
      await saveReceipt({ version: 1, current: pending });
    } else {
      if (locked) {
        if (targetHash !== undefined) {
          // A restart can occur after the old entry was relinked but before
          // the journal was cleared. Only that exact inode proves recovery.
          const current = await lstat(target);
          if (current.dev !== locked.dev || current.ino !== locked.ino)
            throw workingConflict(backup);
        } else {
          await restore(backup);
          targetHash = await digestAt(target);
        }
      }
      await saveReceipt({ version: 1, current: receipt.current });
    }
  }

  if (targetHash !== undefined && targetHash !== receipt.current?.hash)
    throw workingConflict(target);
  if (!copy || copy.index < (receipt.current?.index ?? 0) || !isCurrent()) return;
  const text = Buffer.from(copy.markdown, 'utf8');
  const next = { index: copy.index, hash: hash(text) };
  if (targetHash === next.hash) {
    if (receipt.current?.index !== next.index) await saveReceipt({ version: 1, current: next });
    return;
  }

  await stagedWrite(directory, text, async (temporary) => {
    if (!isCurrent()) return;
    const current = receipt.current;
    const backupId = randomUUID();
    const backup = backupFor(backupId);
    await saveReceipt({ version: 1, current, pending: { ...next, backup: backupId } });
    if (!isCurrent()) return;
    if (targetHash !== undefined) {
      // Move the exact directory entry aside before installing with link (which
      // cannot replace). Re-check the captured bytes so a racing external save
      // is preserved and surfaced, even if it won after our initial read.
      await assertUnchanged(directory);
      await assertOutsideGit(directory.path);
      await rename(target, backup);
      try {
        if ((await digestAt(backup)) !== targetHash) throw workingConflict(target);
      } catch (error) {
        await restore(backup);
        throw error;
      }
      if (!isCurrent()) {
        await restore(backup);
        return;
      }
    }
    await assertUnchanged(directory);
    await assertOutsideGit(directory.path);
    try {
      await link(temporary, target);
    } catch (error) {
      if (hasCode(error, 'EEXIST'))
        throw workingConflict(targetHash === undefined ? target : backup);
      // Retain the journal and any backup. Another reconcile restores the old file.
      throw error;
    }
    // Do not drop the last filesystem link to the old inode: a process
    // that had it open can still write to it after the path replacement.
    if (targetHash !== undefined && (await digestAt(backup)) !== targetHash)
      throw workingConflict(backup);
    await saveReceipt({ version: 1, current: next });
  });
}

export function createRequirementDocumentSaver(options: {
  directory: () => string;
  state: (id: string) => WorkflowState | null | undefined;
}) {
  const errors = new Map<string, string>();
  const saved = new Map<
    string,
    { directory: string; versions: Set<string>; workingPath?: string }
  >();

  return {
    errorFor(id: string) {
      return errors.get(id);
    },
    workingPathFor(id: string) {
      const memo = saved.get(id);
      return memo?.directory === options.directory() ? memo.workingPath : undefined;
    },
    async reconcile(id: string): Promise<void> {
      await documentSaves.runExclusive(id, async () => {
        try {
          const state = options.state(id);
          if (!state) return;
          const versions = documentVersions(state);
          const working = workingCopy(state);
          if (!versions.length && !working) return;
          const directory = options.directory();
          const existing = saved.get(id);
          const memo =
            existing?.directory === directory
              ? existing
              : { directory, versions: new Set<string>() };
          const pending = versions.filter(
            (version) => !memo.versions.has(documentName(id, version))
          );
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
          // Restore an interrupted replacement even when today’s attempt has
          // no publishable version (for example, while it is running or stopped).
          try {
            await writeWorkingCopy(root, id, working, () => {
              const latest = options.state(id);
              return (
                options.directory() === directory &&
                !!latest &&
                isDeepStrictEqual(working, workingCopy(latest))
              );
            });
            const file = join(root.path, workingName(id));
            if ((await statIfPresent(file))?.isFile()) memo.workingPath = file;
          } catch (error) {
            failures.unshift(error);
          }
          if (failures.length) throw failures[0];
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

// A second saver in the desktop process must not interleave replacement journals.
const documentSaves = new KeyedMutex();
