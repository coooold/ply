import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createGeneralAgentTaskRunner } from './general-agent-task';

// Optional contract check with an installed native CLI and an isolated, local-only model.
// Neither the calling user's provider configuration nor credentials enter the child process.
const cli = process.env.PLY_TEST_CODEX_CLI;
it.skipIf(!cli)(
  'submits a task with the native Codex CLI to the configured mock model service',
  async () => {
    const home = await mkdtemp(join(tmpdir(), 'ply-loopback-codex-'));
    const paths: string[] = [];
    const server = createServer((req, res) => {
      paths.push(req.method + ' ' + req.url);
      if (req.method !== 'POST') {
        res.writeHead(404, { Connection: 'close' });
        res.end();
        return;
      }
      const item = {
        id: 'msg_x',
        type: 'message',
        role: 'assistant',
        status: 'completed',
        content: [{ type: 'output_text', text: 'PLY_OK', annotations: [] }],
      };
      const response = {
        id: 'resp_x',
        object: 'response',
        created_at: 1820000000,
        model: 'gpt-6.2-sol',
        status: 'completed',
        output: [item],
        usage: { input_tokens: 10, output_tokens: 3, total_tokens: 13 },
      };
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'close',
      });
      for (const [sequence_number, frame] of [
        { type: 'response.created', response: { ...response, status: 'in_progress', output: [] } },
        {
          type: 'response.output_item.added',
          output_index: 0,
          item: { ...item, status: 'in_progress', content: [] },
        },
        {
          type: 'response.output_text.delta',
          output_index: 0,
          content_index: 0,
          item_id: item.id,
          delta: 'PLY_OK',
        },
        { type: 'response.output_item.done', output_index: 0, item },
        { type: 'response.completed', response },
      ].entries()) {
        res.write(
          'event: ' +
            frame.type +
            '\ndata: ' +
            JSON.stringify({ ...frame, sequence_number }) +
            '\n\n'
        );
      }
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const addr = server.address();
      if (!addr || typeof addr === 'string' || !cli)
        throw new Error('Missing test port or executable');
      const config = [
        'model_provider="loopback"',
        'model="gpt-6.2-sol"',
        'cli_auth_credentials_store="file"',
        '[model_providers.loopback]',
        'name="Local mock"',
        'base_url="http://127.0.0.1:' + addr.port + '/v1"',
        'wire_api="responses"',
        'request_max_retries=0',
        'stream_max_retries=0',
        'requires_openai_auth=false',
        'supports_websockets=false',
      ].join('\n');
      await writeFile(join(home, 'config.toml'), config);
      const cleared = Object.fromEntries(Object.keys(process.env).map((key) => [key, undefined]));
      const run = createGeneralAgentTaskRunner({
        timeoutMs: 45_000,
        resolveProvider: async () => ({
          file: cli,
          env: {
            ...cleared,
            HOME: home,
            CODEX_HOME: home,
            PATH: '/usr/bin:/bin',
            HTTP_PROXY: 'http://127.0.0.1:1',
            HTTPS_PROXY: 'http://127.0.0.1:1',
            ALL_PROXY: 'http://127.0.0.1:1',
            NO_PROXY: 'localhost,127.0.0.1',
          },
        }),
      });
      const answer = await run({
        execution: { provider: 'codex' },
        prompt: 'Reply PLY_OK only.',
      }).catch((error) => {
        throw new Error('Local test requests: ' + JSON.stringify(paths), { cause: error });
      });
      expect(paths).toContain('POST /v1/responses');
      expect(answer).toBe('PLY_OK');
    } finally {
      server.closeAllConnections();
      server.close();
      await rm(home, { recursive: true, force: true });
    }
  },
  60_000
);

const claude = process.env.PLY_TEST_CLAUDE_CLI;
it.skipIf(!claude)(
  'submits a tool-free task with native Claude Code using a loopback-only model service',
  async () => {
    const home = await mkdtemp(join(tmpdir(), 'ply-loopback-claude-'));
    const paths: string[] = [];
    const server = createServer((req, res) => {
      paths.push(req.method + ' ' + req.url);
      if (req.method !== 'POST' || !req.url?.startsWith('/v1/messages')) {
        res.writeHead(404, { Connection: 'close' });
        res.end();
        return;
      }
      if (req.url.startsWith('/v1/messages/count_tokens')) {
        res.setHeader('Content-Type', 'application/json');
        res.end('{"input_tokens":10}');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'close' });
      const frames = [
        {
          type: 'message_start',
          message: {
            id: 'msg_loop',
            type: 'message',
            role: 'assistant',
            content: [],
            model: 'claude-sonnet-4-5',
            stop_reason: null,
            stop_sequence: null,
            usage: { input_tokens: 12, output_tokens: 1 },
          },
        },
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'PLY_OK' } },
        { type: 'content_block_stop', index: 0 },
        {
          type: 'message_delta',
          delta: { stop_reason: 'end_turn', stop_sequence: null },
          usage: { output_tokens: 3 },
        },
        { type: 'message_stop' },
      ];
      for (const frame of frames)
        res.write('event: ' + frame.type + '\ndata: ' + JSON.stringify(frame) + '\n\n');
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const addr = server.address();
      if (!addr || typeof addr === 'string' || !claude)
        throw new Error('Missing test port or executable');
      const cleared = Object.fromEntries(Object.keys(process.env).map((key) => [key, undefined]));
      const run = createGeneralAgentTaskRunner({
        timeoutMs: 45_000,
        resolveProvider: async () => ({
          file: claude,
          env: {
            ...cleared,
            HOME: home,
            CLAUDE_CONFIG_DIR: home,
            PATH: '/usr/bin:/bin',
            ANTHROPIC_BASE_URL: 'http://127.0.0.1:' + addr.port,
            ANTHROPIC_API_KEY: 'loopback-only-placeholder',
            HTTP_PROXY: 'http://127.0.0.1:1',
            HTTPS_PROXY: 'http://127.0.0.1:1',
            ALL_PROXY: 'http://127.0.0.1:1',
            NO_PROXY: 'localhost,127.0.0.1',
          },
        }),
      });
      const onResponse: string[] = [];
      const answer = await run({
        execution: { provider: 'claude', model: { key: 'model', value: 'claude-sonnet-4-5' } },
        prompt: 'Reply PLY_OK only.',
        onResponse: (value) => onResponse.push(value),
      }).catch((error) => {
        throw new Error('Local test requests: ' + JSON.stringify(paths), { cause: error });
      });
      expect(answer).toBe('PLY_OK');
      expect(onResponse).toContain('PLY_OK');
      expect(paths.some((path) => path.startsWith('POST /v1/messages'))).toBe(true);
    } finally {
      server.closeAllConnections();
      server.close();
      await rm(home, { recursive: true, force: true });
    }
  },
  60_000
);
