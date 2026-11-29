import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdir, open, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { TranscriptTurn } from '@ply/core/runtimes/acp/api/client';
import type { HostRuntimesClient } from '@ply/core/services/runtime-broker/api';
import { KeyedMutex } from '@ply/shared/concurrency';
import { redactSecrets } from '@ply/shared/logger';
import { z } from 'zod';
import type { AttemptWorkspace } from './jobs';

const PAGE_MESSAGES = 48;
const MAX_TURNS = 96;
const MAX_ITEMS_PER_TURN = 12;
const MAX_TEXT = 4096;
const MAX_BYTES = 2 * 1024 * 1024;
const CAPTURE_TIMEOUT = 6000;

const messageSchema = z.object({
  id: z.string(),
  role: z.enum(['user', 'assistant']),
  text: z.string().max(MAX_TEXT),
});
const turnSchema = z.object({
  seq: z.number().int().nonnegative(),
  messages: z.array(messageSchema).max(MAX_ITEMS_PER_TURN),
});
const snapshotSchema = z.object({
  version: z.literal(1),
  owner: z.string(),
  turns: z.array(turnSchema).max(MAX_TURNS),
  truncated: z.boolean(),
});

type StoredTurn = z.infer<typeof turnSchema>;
type Snapshot = z.infer<typeof snapshotSchema>;
export type TranscriptPage = {
  kind: 'available' | 'unavailable';
  messages: z.infer<typeof messageSchema>[];
  nextBefore: number | null;
  truncated: boolean;
};

const empty: TranscriptPage = {
  kind: 'unavailable',
  messages: [],
  nextBefore: null,
  truncated: false,
};

function ownerKey(workspace: AttemptWorkspace): string | undefined {
  if (!workspace.conversationId || workspace.provenance !== 'task-service') return undefined;
  return createHash('sha256')
    .update(
      JSON.stringify([
        workspace.requirementId,
        workspace.nodeId,
        workspace.attemptId,
        workspace.projectId,
        workspace.taskId,
        workspace.workspaceId,
        workspace.conversationId,
      ])
    )
    .digest('hex');
}

function safeMessageText(text: string): string {
  // Never store tool arguments/results, raw logs, attachments or credential-looking text.
  // Mask a streamed private key even if cancellation arrived before its closing marker.
  return redactSecrets(
    text.replace(/-----BEGIN[^-\n]{0,40}PRIVATE KEY-----[\s\S]*$/u, '[REDACTED_PRIVATE_KEY]')
  )
    .replace(/\bdata:[^\s)]+/giu, '[REDACTED_DATA_URI]')
    .slice(0, MAX_TEXT);
}

function projectTurn(turn: TranscriptTurn): { turn: StoredTurn; truncated: boolean } {
  const messages = turn.items.flatMap((item) => {
    if (item.kind !== 'message' || !item.text.trim()) return [];
    return [
      {
        id: `${turn.seq}:${item.seq}`,
        role: item.role,
        text: safeMessageText(item.text),
      },
    ];
  });
  return {
    turn: { seq: turn.seq, messages: messages.slice(-MAX_ITEMS_PER_TURN) },
    truncated:
      messages.length > MAX_ITEMS_PER_TURN || messages.some(({ text }) => text.length === MAX_TEXT),
  };
}

function paginate(snapshot: Snapshot | undefined, before?: number): TranscriptPage {
  if (!snapshot) return empty;
  const available = snapshot.turns.filter(
    (turn) => turn.messages.length && (before === undefined || turn.seq < before)
  );
  let start = available.length;
  let count = 0;
  while (start > 0) {
    const desired = count + available[start - 1].messages.length;
    if (desired > PAGE_MESSAGES) break;
    start--;
    count = desired;
  }
  return {
    kind: 'available',
    messages: available.slice(start).flatMap((turn) => turn.messages),
    nextBefore: start > 0 ? available[start].seq : null,
    truncated: snapshot.truncated,
  };
}

type AcpHistory = Pick<HostRuntimesClient['acp'], 'loadHistory'>;

/** A bounded, private read model for history that outlives its ACP activation. */
export function createAttemptTranscriptStore(directory: string) {
  const lanes = new KeyedMutex();
  const pathFor = (owner: string) => join(directory, owner + '.json');

  async function load(owner: string): Promise<Snapshot | undefined> {
    try {
      const file = await open(pathFor(owner), constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        const stat = await file.stat();
        if (!stat.isFile() || stat.size > MAX_BYTES) return undefined;
        const source = await file.readFile('utf8');
        const parsed = snapshotSchema.safeParse(JSON.parse(source));
        return parsed.success && parsed.data.owner === owner ? parsed.data : undefined;
      } finally {
        await file.close();
      }
    } catch {
      return undefined;
    }
  }

  async function save(snapshot: Snapshot) {
    let source = JSON.stringify(snapshot);
    while (Buffer.byteLength(source) > MAX_BYTES) {
      snapshot.turns.shift();
      snapshot.truncated = true;
      source = JSON.stringify(snapshot);
    }
    const file = pathFor(snapshot.owner);
    const temp = file + '.' + randomUUID() + '.tmp';
    await mkdir(directory, { recursive: true, mode: 0o700 });
    try {
      await writeFile(temp, source, { flag: 'wx', mode: 0o600, flush: true });
      await rename(temp, file);
    } finally {
      await rm(temp, { force: true });
    }
  }

  async function collect(
    acp: AcpHistory,
    key: { conversationId: string },
    active?: TranscriptTurn
  ) {
    const signal = AbortSignal.timeout(CAPTURE_TIMEOUT);
    const turns: StoredTurn[] = [];
    let truncated = false;
    let next: number | undefined;
    for (let page = 0; turns.length < MAX_TURNS && page < 4; page++) {
      signal.throwIfAborted();
      const result = await acp.loadHistory(
        { ...key, before: next, limit: Math.min(32, MAX_TURNS - turns.length) },
        { signal, timeoutMs: CAPTURE_TIMEOUT }
      );
      if (!result.success || result.data.kind === 'unavailable') {
        if (active && page === 0) break;
        return undefined;
      }
      for (const turn of result.data.turns) {
        const projected = projectTurn(turn);
        if (projected.turn.seq >= 0) turns.push(projected.turn);
        truncated ||= projected.truncated;
      }
      const cursor = result.data.nextCursor;
      if (cursor === null || (next !== undefined && cursor >= next)) break;
      if (turns.length === MAX_TURNS || page === 3) truncated = true;
      next = cursor;
    }
    // A cancellation can close the very first turn before ACP commits it.
    if (active && active.seq >= 0 && !turns.some((turn) => turn.seq === active.seq)) {
      const projected = projectTurn(active);
      turns.push(projected.turn);
      truncated ||= projected.truncated;
    }
    truncated ||= turns.length > MAX_TURNS;
    return { turns: turns.sort((a, b) => a.seq - b.seq).slice(-MAX_TURNS), truncated };
  }

  return {
    async capture(
      workspace: AttemptWorkspace,
      acp: AcpHistory,
      active?: TranscriptTurn,
      stillOwned: () => boolean = () => true
    ): Promise<void> {
      const owner = ownerKey(workspace);
      if (!owner || !workspace.conversationId) return;
      const key = { conversationId: workspace.conversationId };
      await lanes.runExclusive(owner, async () => {
        const result = await collect(acp, key, active);
        if (!stillOwned() || !result?.turns.some(({ messages }) => messages.length)) return;
        const previous = await load(owner);
        if (
          previous?.turns.length &&
          (previous.turns.at(-1)?.seq ?? -1) > (result.turns.at(-1)?.seq ?? -1)
        ) {
          // Do not replace a complete snapshot during partial activation replay.
          return;
        }
        if (stillOwned()) await save({ version: 1, owner, ...result });
      });
    },
    async read(workspace: AttemptWorkspace, before?: number): Promise<TranscriptPage> {
      const owner = ownerKey(workspace);
      return owner ? paginate(await load(owner), before) : empty;
    },
  };
}
