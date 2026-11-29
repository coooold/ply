import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import {
  applyAskElicitationResponse,
  askUserQuestionsToCreateRequest,
  extractAskUserQuestions,
} from '@agentclientprotocol/claude-agent-acp/dist/elicitation.js';
import { PROTOCOL_VERSION, type CreateElicitationRequest } from '@agentclientprotocol/sdk';
import type { AcpInputDecision } from '@ply/core/runtimes/acp/api';
import { systemClock } from '@ply/shared/scheduling';
import { deferred } from '@ply/shared/testing';
import { describe, expect, it } from 'vitest';
// This protocol fixture deliberately exercises the real broker without booting
// the desktop or exposing private runtime seams through a production export.
import {
  formTimeoutMs,
  InputRequestBroker,
} from '../../../../core/src/runtimes/acp/node/session/input-request-broker';
import { pluginRegistry } from '../../../src/agents/registry';

function openPlyForm(params: CreateElicitationRequest) {
  if (params.mode !== 'form' || !('sessionId' in params))
    throw new Error('expected a session-bound ACP form');
  const broker = new InputRequestBroker(systemClock);
  const id = 'ply-form';
  const result = broker.open(
    id,
    params,
    () => broker.settle(id, { action: 'cancel' }),
    formTimeoutMs(params._meta)
  );
  if (!result) throw new Error('provider form was not representable by ply');
  return {
    ...result,
    respond: (decision: AcpInputDecision) => broker.settle(id, decision),
  };
}

async function withCodexAdapter(
  autoResolution: 'missing' | 'zero',
  check: (turn: {
    readAnswer(): Promise<unknown>;
    opened: Promise<{ raw: CreateElicitationRequest; form: ReturnType<typeof openPlyForm> }>;
    prompt: Promise<unknown>;
    formCount(): number;
  }) => Promise<void>
) {
  const root = await mkdtemp(join(tmpdir(), 'ply-codex-input-'));
  const fixture = join(root, 'fixture-codex.mjs');
  const result = join(root, 'provider-result.json');
  const script = await readFile(new URL('./fake-codex-app-server.mjs', import.meta.url));
  await writeFile(fixture, script, { mode: 0o700 });
  const provider = pluginRegistry.get('codex')?.behavior?.acp;
  if (!provider) throw new Error('Codex adapter is not registered');
  const entry = fileURLToPath(import.meta.resolve('@agentclientprotocol/codex-acp'));
  const child = spawn(process.execPath, [entry], {
    cwd: root,
    env: {
      HOME: root,
      CODEX_HOME: root,
      CODEX_PATH: fixture,
      PATH: dirname(process.execPath) + ':/usr/bin:/bin',
      PLY_TEST_PROVIDER_RESULT: result,
      PLY_TEST_PROVIDER_AUTO_RESOLUTION: autoResolution,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const closed = once(child, 'close');
  const stderr: string[] = [];
  child.stderr.on('data', (data: Buffer) => stderr.push(data.toString('utf8')));
  const opened = deferred<{
    raw: CreateElicitationRequest;
    form: ReturnType<typeof openPlyForm>;
  }>();
  let forms = 0;
  let pending: ReturnType<typeof openPlyForm> | undefined;
  try {
    const agent = provider.connect({ stdin: child.stdin, stdout: child.stdout }, () => ({
      sessionUpdate: async () => {},
      requestPermission: async () => ({ outcome: { outcome: 'cancelled' } }),
      unstable_createElicitation: (raw) => {
        forms++;
        pending = openPlyForm(raw);
        opened.resolve({ raw, form: pending });
        return pending.response;
      },
    }));
    const hello = await agent.initialize({
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: { elicitation: { form: {} } },
    });
    expect(hello.agentInfo?.version).toBe('1.13.1'); // The lockfile adapter, not a hand-rolled ACP proxy.
    const session = await agent.newSession({ cwd: root, mcpServers: [] });
    const prompt = agent.prompt({
      sessionId: session.sessionId,
      prompt: [{ type: 'text', text: 'fixture prompt' }],
    });
    void prompt.catch(() => {}); // Keep early protocol rejection handled until check observes it.
    await check({
      readAnswer: async () => JSON.parse(await readFile(result, 'utf8')) as unknown,
      opened: opened.promise,
      prompt,
      formCount: () => forms,
    });
  } catch (error) {
    if (stderr.length) throw new Error(stderr.join(''), { cause: error });
    throw error;
  } finally {
    pending?.respond({ action: 'cancel' });
    child.stdin.end();
    try {
      const exited = await Promise.race([
        closed.then(() => true),
        sleep(1500, false, { ref: false }),
      ]);
      if (!exited) {
        child.kill('SIGKILL');
        await closed;
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
}

describe('original provider question protocol', () => {
  it.skipIf(process.platform === 'win32')(
    'waits for answers after an old Codex app server omits autoResolutionMs',
    async () => {
      await withCodexAdapter('missing', async (turn) => {
        const { raw, form } = await Promise.race([
          turn.opened,
          turn.prompt.then(() => {
            throw new Error('The turn completed without waiting for the question');
          }),
        ]);
        expect(raw).toMatchObject({ sessionId: 'fixture-thread', toolCallId: 'fixture-ask' });
        expect(form.request.fields).toMatchObject([
          {
            id: 'strategy',
            type: 'single-select',
            options: [{ value: 'Keep' }, { value: 'None of the above' }],
          },
          {
            id: 'strategy_note',
            type: 'text',
            required: false,
            customAnswerFor: { fieldId: 'strategy', optionValue: 'None of the above' },
          },
          { id: 'proof', type: 'text', required: true },
        ]);
        // Do not submit in the same event loop turn: a missing timeout is not zero.
        const settled = await Promise.race([turn.prompt.then(() => true), sleep(35, false)]);
        expect(settled).toBe(false);
        expect(
          form.respond({
            action: 'accept',
            content: {
              strategy: 'None of the above',
              strategy_note: 'Use a local fixture instead',
              proof: 'Confirm original tool response',
            },
          })
        ).toBeNull();
        await expect(turn.prompt).resolves.toMatchObject({ stopReason: 'end_turn' });
        expect(turn.formCount()).toBe(1);
        await expect(turn.readAnswer()).resolves.toEqual({
          id: 'fixture-app-server-input',
          prompts: 1,
          answer: {
            answers: {
              strategy: {
                answers: ['None of the above', 'user_note: Use a local fixture instead'],
              },
              proof: { answers: ['Confirm original tool response'] },
            },
          },
        });
      });
    },
    10_000
  );

  it.skipIf(process.platform === 'win32')(
    'preserves explicit zero-time Codex auto-resolution without an extra prompt',
    async () => {
      await withCodexAdapter('zero', async (turn) => {
        await expect(turn.prompt).resolves.toMatchObject({ stopReason: 'end_turn' });
        await expect(turn.readAnswer()).resolves.toEqual({
          id: 'fixture-app-server-input',
          prompts: 1,
          answer: { answers: {} },
        });
      });
    },
    10_000
  );

  it('round-trips the locked Claude adapter’s single, multi-select and Other answers into the same tool input', async () => {
    // This is the Agent SDK tool request, not an already-normalized ACP form.
    const toolInput = {
      questions: [
        {
          header: 'Strategy',
          question: 'Which strategy?',
          multiSelect: false,
          options: [{ label: 'Keep', description: 'Keep existing behavior' }],
        },
        {
          header: 'Tests',
          question: 'Which checks?',
          multiSelect: true,
          options: [
            { label: 'Unit', description: 'Unit tests' },
            { label: 'Browser', description: 'Browser tests' },
          ],
        },
        {
          header: 'Environment',
          question: 'Where?',
          multiSelect: false,
          options: [{ label: 'Local', description: 'Use a local fixture' }],
        },
      ],
    };
    const questions = extractAskUserQuestions(toolInput);
    if (!questions) throw new Error('Claude rejected the fixture questions');
    const outbound = askUserQuestionsToCreateRequest(questions, 'claude-session', 'ask-tool-7');
    // Claude has a different, broader SDK type. Cross the JSON boundary just
    // as the live ACP connection does, and check its session-bound form below.
    const requested = JSON.parse(JSON.stringify(outbound)) as CreateElicitationRequest;
    expect(requested).toMatchObject({
      mode: 'form',
      sessionId: 'claude-session',
      toolCallId: 'ask-tool-7',
    });
    const form = openPlyForm(requested);
    expect(form.request.fields).toMatchObject([
      {
        id: 'question_0',
        type: 'single-select',
        options: [{ value: 'Keep', description: 'Keep existing behavior' }],
      },
      { id: 'question_0_custom', type: 'text', customAnswerFor: { fieldId: 'question_0' } },
      {
        id: 'question_1',
        type: 'multi-select',
        options: [{ value: 'Unit' }, { value: 'Browser' }],
      },
      { id: 'question_1_custom', type: 'text', customAnswerFor: { fieldId: 'question_1' } },
      { id: 'question_2', type: 'single-select' },
      { id: 'question_2_custom', type: 'text', customAnswerFor: { fieldId: 'question_2' } },
    ]);
    expect(
      form.respond({
        action: 'accept',
        content: {
          question_0: 'Keep',
          question_0_custom: 'unless requested otherwise',
          question_1: ['Unit', 'Browser'],
          question_1_custom: 'API, with "fixtures"',
          question_2_custom: 'A disposable workspace',
        },
      })
    ).toBeNull();
    const result = applyAskElicitationResponse(await form.response, toolInput, questions);
    expect(result).toEqual({
      action: 'answered',
      updatedInput: {
        ...toolInput,
        answers: {
          'Which strategy?': 'Keep',
          'Which checks?': 'Unit, Browser, ' + JSON.stringify('API, with "fixtures"'),
          'Where?': 'A disposable workspace',
        },
        annotations: { 'Which strategy?': { notes: 'unless requested otherwise' } },
      },
    });
    expect(form.respond({ action: 'decline' })).toContain('no longer pending');
  });
});
