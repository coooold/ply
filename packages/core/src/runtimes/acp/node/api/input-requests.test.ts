import {
  AgentSideConnection,
  ClientSideConnection,
  ndJsonStream,
  type CreateElicitationRequest,
  type CreateElicitationResponse,
  type InitializeRequest,
} from '@agentclientprotocol/sdk';
import { createManualClock } from '@ply/shared/testing';
import { createTestWire } from '@ply/wire/testing';
import { describe, expect, it, vi } from 'vitest';
import {
  ACP_FORM_CUSTOM_ANSWER_META_KEY,
  ACP_FORM_SECRET_META_KEY,
  ACP_FORM_TIMEOUT_META_KEY,
  acpApiContract,
} from '#runtimes/acp/api';
import { makeAcpHarness, makeStartInput } from '#runtimes/acp/node/acp-test-support';
import { AcpRuntime } from '#runtimes/acp/node/runtime/runtime';
import { createAcpController } from './controller';

describe('ACP form elicitation', () => {
  it('round-trips an agent request and an explicit answer over ACP and Wire', async () => {
    const h = harness();
    await using _dispose = h.dispose;
    const origin = { conversationId: 'requester' };
    const sibling = { conversationId: 'sibling' };
    await h.start(origin);
    await h.start(sibling);

    expect(h.initialized).toHaveBeenCalledWith(
      expect.objectContaining({
        clientCapabilities: expect.objectContaining({ elicitation: { form: {} } }),
      })
    );
    const { client } = h.wire;
    const summaries = client.sessions.state(undefined, 'list');
    const state = client.session.state(origin, 'state');
    await client.sendPrompt({
      ...origin,
      promptId: crypto.randomUUID(),
      prompt: { text: 'Compare the options and ask the user.' },
    });
    const [request] = await vi.waitFor(async () => {
      const active = (await state.snapshot()).data;
      expect(active?.pendingInputRequests).toHaveLength(1);
      expect(active?.canSubmit).toBe(false);
      return active?.pendingInputRequests ?? [];
    });
    expect(request).toMatchObject({
      message: 'Choose a database',
      fields: [
        {
          type: 'single-select',
          id: 'database',
          title: 'Database',
          required: true,
          options: [
            { value: 'sqlite', title: 'SQLite' },
            { value: 'postgres', title: 'Postgres' },
          ],
        },
        {
          type: 'multi-select',
          id: 'constraints',
          options: [{ value: 'offline', title: 'Offline' }],
        },
        { type: 'text', id: 'code', secret: true },
      ],
    });
    expect(request?.fields[2]).not.toHaveProperty('defaultValue');
    if (!request) throw new Error('Expected a pending input request');
    const list = (await summaries.snapshot()).data;
    expect(list?.requester?.pendingInputRequestCount).toBe(1);
    expect(list?.sibling?.pendingInputRequestCount ?? 0).toBe(0);

    const answer = {
      requestId: request.id,
      action: 'accept' as const,
      content: { database: 'sqlite', constraints: ['offline'], code: 'mock private text' },
    };
    await expect(client.resolveInputRequest({ ...sibling, ...answer })).resolves.toMatchObject({
      success: false,
      error: { type: 'invalid_state' },
    });
    await expect(
      client.resolveInputRequest({ ...origin, ...answer, content: { database: 'unknown' } })
    ).resolves.toMatchObject({ success: false, error: { type: 'invalid_state' } });
    expect((await state.snapshot()).data?.pendingInputRequests).toHaveLength(1);
    expect(h.received).not.toHaveBeenCalled();

    await expect(client.resolveInputRequest({ ...origin, ...answer })).resolves.toMatchObject({
      success: true,
    });
    await vi.waitFor(() =>
      expect(h.received).toHaveBeenCalledWith({
        action: 'accept',
        content: answer.content,
      })
    );
    await vi.waitFor(async () => {
      expect((await state.snapshot()).data?.pendingInputRequests ?? []).toHaveLength(0);
      expect((await summaries.snapshot()).data?.requester?.pendingInputRequestCount ?? 0).toBe(0);
    });
    await expect(client.resolveInputRequest({ ...origin, ...answer })).resolves.toMatchObject({
      success: false,
      error: { type: 'invalid_state' },
    });
    const transcript = await client.exportAcpTranscript(origin);
    expect(transcript).toMatchObject({ success: true });
    if (transcript.success) expect(transcript.data.transcript).not.toContain('mock private text');
  });

  it('groups only explicitly representable custom answers without opening closed enums', async () => {
    const h = harness();
    await using _dispose = h.dispose;
    const session = { conversationId: 'companions' };
    await h.start(session);
    const custom = (questionId: string, optionValue?: string) => ({
      type: 'string' as const,
      _meta: {
        [ACP_FORM_CUSTOM_ANSWER_META_KEY]: { questionId, isCustomAnswer: true, optionValue },
      },
    });
    const reply = h.ask({
      ...form,
      requestedSchema: {
        type: 'object',
        required: ['strictChoice', 'requiredText'],
        properties: {
          strictChoice: { type: 'string', enum: ['one', 'other'] },
          unrelatedText: custom('strictChoice'),
          invalidOption: custom('strictChoice', 'not an enum value'),
          requiredText: custom('strictChoice', 'other'),
          valid: custom('strictChoice', 'other'),
          confusingDuplicate: custom('strictChoice', 'other'),
        },
      },
    });
    const state = h.wire.client.session.state(session, 'state');
    const request = await vi.waitFor(async () => {
      const req = (await state.snapshot()).data?.pendingInputRequests?.[0];
      expect(req).toBeDefined();
      if (!req) throw new Error('Expected a pending form');
      return req;
    });
    expect(
      request.fields.filter((field) => field.type === 'text' && field.customAnswerFor)
    ).toEqual([
      expect.objectContaining({
        id: 'valid',
        customAnswerFor: { fieldId: 'strictChoice', optionValue: 'other' },
      }),
    ]);
    await expect(
      h.wire.client.resolveInputRequest({
        ...session,
        requestId: request.id,
        action: 'accept',
        content: { strictChoice: 'custom', requiredText: 'ok' },
      })
    ).resolves.toMatchObject({ success: false });
    const content = { strictChoice: 'other', requiredText: 'ok', valid: 'my choice' };
    await expect(
      h.wire.client.resolveInputRequest({
        ...session,
        requestId: request.id,
        action: 'accept',
        content,
      })
    ).resolves.toMatchObject({ success: true });
    await expect(reply).resolves.toEqual({ action: 'accept', content });
  });

  it('releases pending agent calls on stop and rejects unknown or unsupported requests', async () => {
    const clock = createManualClock(0);
    const scheduling = vi.spyOn(clock, 'schedule');
    const h = harness(clock);
    await using _dispose = h.dispose;
    const conversation = { conversationId: 'stopped' };
    await h.start(conversation);

    await expect(h.ask({ ...form, sessionId: 'unknown' })).resolves.toEqual({ action: 'cancel' });
    await expect(
      h.ask({
        mode: 'url',
        sessionId: 'session-1',
        elicitationId: 'url',
        message: 'Not supported',
        url: 'https://example.test',
      })
    ).resolves.toEqual({ action: 'cancel' });

    const pending = h.ask({ ...form, _meta: { [ACP_FORM_TIMEOUT_META_KEY]: 5000 } });
    const state = h.wire.client.session.state(conversation, 'state');
    await vi.waitFor(async () => {
      const current = (await state.snapshot()).data;
      expect(current).toMatchObject({ lifecycle: 'ready', canSubmit: false });
      expect(current?.pendingInputRequests).toHaveLength(1);
    });
    await clock.advanceBy(1200);
    await h.runtime.manager.sweepNow();
    expect((await state.snapshot()).data?.pendingInputRequests).toHaveLength(1);
    await h.runtime.stopSession(conversation.conversationId);
    await expect(pending).resolves.toEqual({ action: 'cancel' });
    const timerIndex = scheduling.mock.calls.findIndex(([delay]) => delay === 5000);
    expect(scheduling.mock.results[timerIndex]?.value).toMatchObject({ active: false });
    expect((await state.snapshot()).data?.pendingInputRequests ?? []).toHaveLength(0);
  });

  it('keeps concurrent forms separate and declines schemas with untrusted regular expressions', async () => {
    const h = harness();
    await using _dispose = h.dispose;
    const conversation = { conversationId: 'concurrent' };
    await h.start(conversation);
    await expect(
      h.ask({
        ...form,
        requestedSchema: { properties: { text: { type: 'string', pattern: '^test$' } } },
      })
    ).resolves.toEqual({ action: 'decline' });
    const first = h.ask(form);
    const second = h.ask({ ...form, message: 'Second question' });
    const state = h.wire.client.session.state(conversation, 'state');
    const requests = await vi.waitFor(async () => {
      const current = (await state.snapshot()).data?.pendingInputRequests ?? [];
      expect(current).toHaveLength(2);
      return current;
    });
    const [left, right] = requests;
    if (!left || !right) throw new Error('Expected two pending input requests');
    expect(right.message).toBe('Second question');
    await h.wire.client.resolveInputRequest({
      ...conversation,
      requestId: right.id,
      action: 'decline',
    });
    await expect(second).resolves.toEqual({ action: 'decline' });
    expect((await state.snapshot()).data?.pendingInputRequests).toMatchObject([{ id: left.id }]);
    await h.wire.client.resolveInputRequest({
      ...conversation,
      requestId: left.id,
      action: 'cancel',
    });
    await expect(first).resolves.toEqual({ action: 'cancel' });
  });

  it('cancels an expired form without cancelling the turn and disarms an answered form', async () => {
    const clock = createManualClock(0);
    const scheduling = vi.spyOn(clock, 'schedule');
    const h = harness(clock, 40);
    await using _dispose = h.dispose;
    const conversation = { conversationId: 'expires' };
    await h.start(conversation);
    const { client } = h.wire;
    const state = client.session.state(conversation, 'state');
    await client.sendPrompt({
      ...conversation,
      promptId: crypto.randomUUID(),
      prompt: { text: 'Ask until the deadline.' },
    });
    await vi.waitFor(async () => {
      const current = (await state.snapshot()).data;
      expect(current?.pendingInputRequests).toHaveLength(1);
      expect(current?.lifecycle).toBe('working');
    });
    await clock.advanceBy(39);
    expect((await state.snapshot()).data?.pendingInputRequests).toHaveLength(1);
    await clock.advanceBy(1);
    await vi.waitFor(() =>
      expect(h.received).toHaveBeenCalledExactlyOnceWith({ action: 'cancel' })
    );
    await vi.waitFor(async () => {
      const current = (await state.snapshot()).data;
      expect(current?.pendingInputRequests ?? []).toHaveLength(0);
      expect(current?.lastStopReason).toBe('end_turn');
    });

    const manual = h.ask({ ...form, _meta: { [ACP_FORM_TIMEOUT_META_KEY]: 80 } });
    const id = await vi.waitFor(async () => {
      const current = (await state.snapshot()).data?.pendingInputRequests?.[0];
      if (!current) throw new Error('Expected a pending input request');
      return current.id;
    });
    const timer =
      scheduling.mock.results[scheduling.mock.calls.findIndex(([delay]) => delay === 80)]?.value;
    expect(timer).toMatchObject({ active: true });
    await expect(
      client.resolveInputRequest({
        ...conversation,
        requestId: id,
        action: 'cancel',
        content: { code: 'discarded rather than returned' },
      })
    ).resolves.toMatchObject({ success: true });
    await expect(manual).resolves.toEqual({ action: 'cancel' });
    expect(timer).toMatchObject({ active: false });
    await clock.advanceBy(80);
    expect((await state.snapshot()).data?.pendingInputRequests ?? []).toHaveLength(0);
  });
});

const form = {
  mode: 'form',
  sessionId: 'session-1',
  message: 'Choose a database',
  requestedSchema: {
    type: 'object',
    required: ['database'],
    properties: {
      database: {
        type: 'string',
        title: 'Database',
        oneOf: [
          { const: 'sqlite', title: 'SQLite' },
          { const: 'postgres', title: 'Postgres' },
        ],
      },
      constraints: {
        type: 'array',
        items: { anyOf: [{ const: 'offline', title: 'Offline' }] },
      },
      code: {
        type: 'string',
        default: 'must-not-be-projected',
        _meta: { [ACP_FORM_SECRET_META_KEY]: true },
      },
    },
  },
} satisfies CreateElicitationRequest;

function harness(clock?: ReturnType<typeof createManualClock>, promptTimeout?: number) {
  let nextSessionId = 0;
  let agentSide: AgentSideConnection | undefined;
  const initialized = vi.fn<(input: InitializeRequest) => void>();
  const received = vi.fn<(response: CreateElicitationResponse) => void>();
  const clientToAgent = new TransformStream<Uint8Array, Uint8Array>();
  const agentToClient = new TransformStream<Uint8Array, Uint8Array>();
  async function ask(request: CreateElicitationRequest) {
    if (!agentSide) throw new Error('Test agent has not been connected');
    return agentSide.unstable_createElicitation(request);
  }
  const h = makeAcpHarness({
    ...(clock && {
      clock,
      lifecycle: { session: { kind: 'idle-after', outputMs: 1000 }, sweepIntervalMs: 100 },
    }),
    acpBehavior: {
      buildSpawn: () => ({ command: '/fake/agent', args: [] }),
      connect: (_io, toClient) => {
        agentSide = new AgentSideConnection(
          () => ({
            initialize(input) {
              initialized(input);
              return { protocolVersion: 1 };
            },
            newSession: () => ({ sessionId: `session-${++nextSessionId}` }),
            authenticate() {},
            async prompt({ sessionId }) {
              received(
                await ask({
                  ...form,
                  sessionId,
                  ...(promptTimeout !== undefined && {
                    _meta: { [ACP_FORM_TIMEOUT_META_KEY]: promptTimeout },
                  }),
                })
              );
              return { stopReason: 'end_turn' };
            },
            cancel() {},
            closeSession: () => ({}),
          }),
          ndJsonStream(agentToClient.writable, clientToAgent.readable)
        );
        return new ClientSideConnection(
          (agent) => toClient(agent as never),
          ndJsonStream(clientToAgent.writable, agentToClient.readable)
        );
      },
    },
  });
  const runtime = new AcpRuntime(h.deps);
  const wire = createTestWire(acpApiContract, createAcpController(runtime));
  return {
    wire,
    runtime,
    ask,
    initialized,
    received,
    dispose: {
      async [Symbol.asyncDispose]() {
        wire.dispose();
        await runtime.dispose();
      },
    },
    async start(input: { conversationId: string }) {
      const result = await wire.client.startSession({ ...makeStartInput(input), mode: 'fresh' });
      expect(result.success).toBe(true);
    },
  };
}
