import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { MAX_SKILL_HUB_CONTEXT_LENGTH } from '@ply/builtin-skills';
import type { Logger } from '@ply/shared/logger';
import { describe, expect, it, vi } from 'vitest';
import type { ResolvedTuiProvider } from '#services/agent-plugins/api/plugins';
import {
  defaultHookEventParser,
  makeStdinHookCommand,
} from '#services/agent-plugins/api/plugins/helpers';
import { TuiHookPipeline } from './hook-pipeline';
import { TuiHookServer } from './hook-server';

const logger = {
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
} as unknown as Logger;

const skillHubContext = '测试用 SkillHub 写作指引';

function createPipeline(
  validateSessionId?: (id: string) => boolean,
  providerId = 'p',
  getSkillHubContext = vi.fn<
    (providerId: string) => string | undefined | Promise<string | undefined>
  >(() => skillHubContext)
) {
  const applyCanonicalEvent = vi.fn();
  const provider = {
    parseHookEvent: (type: string, body: Record<string, unknown>) =>
      type === 'stop'
        ? {
            kind: 'status' as const,
            type: 'stop' as const,
            providerSessionId: typeof body.session_id === 'string' ? body.session_id : undefined,
          }
        : defaultHookEventParser(type, body),
    validateSessionId,
  } as unknown as ResolvedTuiProvider;
  const pipeline = new TuiHookPipeline({
    getConversationConfig: (id) => (id === 'conv-1' ? { conversationId: id, providerId } : null),
    getProvider: () => provider,
    getSkillHubContext,
    applyCanonicalEvent,
    logger,
  });
  return { pipeline, applyCanonicalEvent, getSkillHubContext };
}

describe('TuiHookPipeline', () => {
  it.each(['codex', 'claude'])(
    'returns %s hook context only for a valid managed SessionStart',
    async (providerId) => {
      const { pipeline, applyCanonicalEvent, getSkillHubContext } = createPipeline(
        (id) => id.startsWith('ok-'),
        providerId
      );
      const request = { ptyId: 'conv-1', type: 'session-start', body: '{"session_id":"ok-1"}' };

      expect(await pipeline.handle(request)).toEqual({
        hookSpecificOutput: {
          hookEventName: 'SessionStart',
          additionalContext: skillHubContext,
        },
      });
      expect(applyCanonicalEvent).toHaveBeenCalledWith('conv-1', providerId, {
        kind: 'session',
        providerSessionId: 'ok-1',
      });
      await expect(pipeline.handle({ ...request, ptyId: 'other' })).resolves.toBeUndefined();
      await expect(
        pipeline.handle({ ...request, body: '{"session_id":"bad-1"}' })
      ).resolves.toBeUndefined();
      await expect(pipeline.handle({ ...request, type: 'stop' })).resolves.toBeUndefined();
      expect(getSkillHubContext).toHaveBeenCalledExactlyOnceWith(providerId);
      const unsupported = createPipeline();
      await expect(unsupported.pipeline.handle(request)).resolves.toBeUndefined();
      expect(unsupported.getSkillHubContext).not.toHaveBeenCalled();
    }
  );

  it.skipIf(process.platform === 'win32')(
    'delivers context on stdout through the existing POSIX hook only when authenticated',
    async () => {
      const { pipeline, applyCanonicalEvent } = createPipeline(undefined, 'claude');
      const server = new TuiHookServer((raw) => pipeline.handle(raw), logger);
      try {
        const { port, token } = await server.ensureStarted();
        const command = makeStdinHookCommand('session-start');
        const run = (nonce: string) =>
          promisify(execFile)(
            '/bin/sh',
            ['-c', `printf '%s' '{"session_id":"abc"}' | { ${command}; }`],
            {
              env: {
                ...process.env,
                EMDASH_HOOK_PORT: String(port),
                EMDASH_HOOK_NONCE: nonce,
                EMDASH_PTY_ID: 'conv-1',
              },
            }
          );
        expect((await run('wrong-nonce')).stdout).toBe('');
        expect(applyCanonicalEvent).not.toHaveBeenCalled();
        expect(JSON.parse((await run(token)).stdout)).toEqual({
          hookSpecificOutput: {
            hookEventName: 'SessionStart',
            additionalContext: skillHubContext,
          },
        });
        expect(applyCanonicalEvent).toHaveBeenCalledOnce();
      } finally {
        server.stop();
      }
    }
  );

  it('保留会话回报：无缓存、读取失败或内容超出预算不妨碍启动', async () => {
    const getSkillHubContext = vi
      .fn<(providerId: string) => string | undefined | Promise<string | undefined>>()
      .mockReturnValueOnce(undefined)
      .mockRejectedValueOnce(new Error('test cache failure'))
      .mockReturnValueOnce('x'.repeat(MAX_SKILL_HUB_CONTEXT_LENGTH + 1));
    const { pipeline, applyCanonicalEvent } = createPipeline(
      undefined,
      'claude',
      getSkillHubContext
    );
    const request = { ptyId: 'conv-1', type: 'session-start', body: '{"session_id":"ok-1"}' };

    for (let count = 1; count <= 3; count++) {
      await expect(pipeline.handle(request)).resolves.toBeUndefined();
      expect(applyCanonicalEvent).toHaveBeenCalledTimes(count);
    }
  });

  it('keeps a valid session id carried on a status event', async () => {
    const { pipeline, applyCanonicalEvent } = createPipeline((id) => id.startsWith('ok-'));

    await pipeline.handle({ ptyId: 'conv-1', type: 'stop', body: '{"session_id":"ok-1"}' });

    expect(applyCanonicalEvent).toHaveBeenCalledWith('conv-1', 'p', {
      kind: 'status',
      type: 'stop',
      providerSessionId: 'ok-1',
    });
  });

  it('strips an invalid session id from a status event but still applies the status', async () => {
    const { pipeline, applyCanonicalEvent } = createPipeline((id) => id.startsWith('ok-'));

    await pipeline.handle({ ptyId: 'conv-1', type: 'stop', body: '{"session_id":"bad-1"}' });

    expect(applyCanonicalEvent).toHaveBeenCalledTimes(1);
    const event = applyCanonicalEvent.mock.calls[0]![2];
    expect(event).toMatchObject({ kind: 'status', type: 'stop' });
    expect(event.providerSessionId).toBeUndefined();
  });
});
