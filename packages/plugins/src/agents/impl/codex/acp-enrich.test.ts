import type { CreateElicitationRequest, SessionUpdate } from '@agentclientprotocol/sdk';
import {
  ACP_FORM_SECRET_META_KEY,
  ACP_FORM_TIMEOUT_META_KEY,
  decodeSessionUpdate,
  wrapHiddenContext,
} from '@ply/core/runtimes/acp/api';
import { describe, expect, it } from 'vitest';
import { enrichCodexInputRequest, enrichCodexUpdate } from './acp-enrich';

const startupFailure = (server: string): SessionUpdate => ({
  sessionUpdate: 'tool_call',
  toolCallId: `mcp_startup.${encodeURIComponent(server)}`,
  title: `mcp__${server}__startup`,
  kind: 'other',
  status: 'failed',
  content: [{ type: 'content', content: { type: 'text', text: 'Connection refused' } }],
});

describe('Codex session titles', () => {
  const flattenedContext = wrapHiddenContext(
    '[ply-builtin-skills]\n\nply writing context\n\nIssue metadata'
  ).replace(/\s+/g, ' ');
  const ordinaryTitle = wrapHiddenContext('visible title markup').replace(/\s+/g, ' ');
  const visibleMarker = 'Explain <emdash-hidden-context> syntax';
  it.each([
    [`Export records ${flattenedContext}`, { kind: 'title', title: 'Export records' }],
    [flattenedContext, { kind: 'ignored' }],
    [
      `Explain ${flattenedContext} markers`,
      { kind: 'title', title: `Explain ${flattenedContext} markers` },
    ],
    ['Export records', { kind: 'title', title: 'Export records' }],
    [ordinaryTitle, { kind: 'title', title: ordinaryTitle }],
    [`${visibleMarker} ${flattenedContext}`, { kind: 'title', title: visibleMarker }],
  ])('does not expose attached prompt context in the fallback title', (title, expected) => {
    const raw = { sessionUpdate: 'session_info_update', title } as SessionUpdate;
    expect(enrichCodexUpdate(decodeSessionUpdate(raw), raw)).toEqual(expected);
  });
});

describe('Codex MCP startup diagnostics', () => {
  it('extracts the server identity without parsing diagnostic prose', () => {
    const raw = startupFailure('docs / team_ä');
    expect(enrichCodexUpdate(decodeSessionUpdate(raw), raw)).toEqual({
      kind: 'mcp_startup_failure',
      server: 'docs / team_ä',
      error: 'Connection refused',
    });
  });

  it.each([
    { toolCallId: 'ordinary-tool-call' },
    { toolCallId: 'mcp_startup.%ZZ' },
    { title: 'mcp__docs__search' },
    { status: 'completed' as const },
    { kind: 'execute' as const },
  ])('preserves nonmatching events: %j', (overrides) => {
    const raw = { ...startupFailure('docs'), ...overrides } as SessionUpdate;
    const decoded = decodeSessionUpdate(raw);
    expect(enrichCodexUpdate(decoded, raw)).toBe(decoded);
  });
});

describe('Codex form input hints', () => {
  const input = {
    mode: 'form',
    sessionId: 'session-1',
    message: 'A question',
    requestedSchema: {
      properties: {
        privateAnswer: { type: 'string', _meta: { codex: { isSecret: true } } },
        publicAnswer: { type: 'string', _meta: { codex: { isSecret: false } } },
      },
    },
    _meta: { codex: { autoResolutionMs: 700 } },
  } satisfies CreateElicitationRequest;

  it('translates explicit timeout and sensitivity hints without mutating provider input', () => {
    expect(enrichCodexInputRequest(input)).toMatchObject({
      _meta: { [ACP_FORM_TIMEOUT_META_KEY]: 700 },
      requestedSchema: {
        properties: {
          privateAnswer: {
            _meta: { [ACP_FORM_SECRET_META_KEY]: true },
          },
          publicAnswer: input.requestedSchema.properties.publicAnswer,
        },
      },
    });
    expect(input._meta).not.toHaveProperty(ACP_FORM_TIMEOUT_META_KEY);
    expect(input.requestedSchema.properties.privateAnswer._meta).not.toHaveProperty(
      ACP_FORM_SECRET_META_KEY
    );
  });

  it('does not infer a timeout or mark a field sensitive from unknown values', () => {
    const unsupported = {
      ...input,
      _meta: { codex: { autoResolutionMs: null } },
      requestedSchema: {
        properties: { foo: { type: 'string', _meta: { codex: { isSecret: 'yes' } } } },
      },
    } satisfies CreateElicitationRequest;
    expect(enrichCodexInputRequest(unsupported)).toBe(unsupported);
  });
});
