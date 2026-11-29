#!/usr/bin/env node
// Local NDJSON-only app-server stand-in. It cannot reach an account or model.
import { writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

if (process.argv[2] !== 'app-server' || !process.env.PLY_TEST_PROVIDER_RESULT) {
  throw new Error('fixture may only run as the isolated test app server');
}

const threadId = 'fixture-thread';
const titleThreadId = 'fixture-ephemeral-title';
const turnId = 'fixture-turn';
const itemId = 'fixture-ask';
const requestId = 'fixture-app-server-input';
const send = (message) => process.stdout.write(JSON.stringify(message) + '\n');
const reply = (id, result) => send({ id, result });
const notify = (method, params) => send({ method, params });
const turn = (status) => ({ id: turnId, items: [], error: null, status });
let prompts = 0;

const model = {
  id: 'fixture-model',
  model: 'fixture-model',
  displayName: 'Fixture only',
  description: 'No model service',
  isDefault: true,
  defaultReasoningEffort: 'medium',
  supportedReasoningEfforts: [{ reasoningEffort: 'medium', description: 'Default' }],
};

const lines = createInterface({ input: process.stdin });
lines.on('line', (line) => {
  const message = JSON.parse(line);
  if (message.id === requestId && !message.method) {
    writeFileSync(
      process.env.PLY_TEST_PROVIDER_RESULT,
      JSON.stringify({ answer: message.result, id: requestId, prompts })
    );
    notify('turn/completed', { threadId, turn: turn('completed') });
    return;
  }
  if (message.id === undefined) return;
  switch (message.method) {
    case 'initialize':
      reply(message.id, { userAgent: 'ply-fixture', codexHome: process.env.CODEX_HOME });
      break;
    case 'account/read':
      reply(message.id, { account: null, requiresOpenaiAuth: false });
      break;
    case 'config/read':
      reply(message.id, { config: {}, origins: {}, layers: [] });
      break;
    case 'skills/list':
      reply(message.id, { data: [] });
      break;
    case 'thread/start':
      reply(message.id, {
        thread: {
          id: message.params.ephemeral ? titleThreadId : threadId,
          cwd: process.cwd(),
          turns: [],
        },
        model: model.id,
        modelProvider: 'openai',
        reasoningEffort: 'medium',
        approvalPolicy: 'never',
        sandbox: { mode: 'readOnly' },
      });
      break;
    case 'model/list':
      reply(message.id, { data: [model], nextCursor: null });
      break;
    case 'turn/start':
      // codex-acp can start an independent, ephemeral title-generation turn.
      // Do not count that as a user prompt or emit a user question for it.
      if (message.params.threadId === titleThreadId) {
        const titleTurn = { id: 'title-turn', items: [], error: null };
        reply(message.id, { turn: { ...titleTurn, status: 'inProgress' } });
        notify('turn/completed', {
          threadId: titleThreadId,
          turn: { ...titleTurn, status: 'completed' },
        });
        break;
      }
      prompts++;
      reply(message.id, { turn: turn('inProgress') });
      notify('turn/started', { threadId, turn: turn('inProgress') });
      send({
        id: requestId,
        method: 'item/tool/requestUserInput',
        params: {
          threadId,
          turnId,
          itemId,
          ...(process.env.PLY_TEST_PROVIDER_AUTO_RESOLUTION === 'zero'
            ? { autoResolutionMs: 0 }
            : {}),
          questions: [
            {
              id: 'strategy',
              header: 'Strategy',
              question: 'Which strategy?',
              isOther: true,
              isSecret: false,
              options: [{ label: 'Keep', description: 'Keep existing behavior' }],
            },
            {
              id: 'proof',
              header: 'Proof',
              question: 'How can we verify it?',
              isOther: false,
              isSecret: false,
              options: null,
            },
          ],
        },
      });
      break;
    default:
      send({
        id: message.id,
        error: { code: -32601, message: 'unexpected fixture method: ' + message.method },
      });
  }
});
