import type { TranscriptTurn } from '@ply/core/runtimes/acp/api/client';
import { describe, expect, it } from 'vitest';
import { attemptOutcome } from './attempt-events';

const turn = (id: string, outcome?: TranscriptTurn['outcome']): TranscriptTurn => ({
  id,
  seq: 0,
  initiator: 'user',
  items: [{ id, seq: 0, kind: 'message', role: 'user', promptId: id, text: '相同指令' }],
  outcome,
});
describe('attemptOutcome', () => {
  it('requires both the matching prompt and authoritative end_turn', () => {
    expect(
      attemptOutcome([turn('old', { kind: 'done', reason: 'end_turn' }), turn('next')], 'next')
    ).toBeUndefined();
    expect(attemptOutcome([turn('next', { kind: 'done', reason: 'end_turn' })], 'next')).toEqual({
      success: true,
    });
  });
  it('does not unlock dependencies after refusal, limits, or process failure', () => {
    for (const outcome of [
      { kind: 'done', reason: 'max_tokens' },
      { kind: 'done', reason: 'refusal' },
      { kind: 'error', reason: 'process_closed' },
    ] as const) {
      expect(attemptOutcome([turn('id', outcome)], 'id')?.success).toBe(false);
    }
  });
});
