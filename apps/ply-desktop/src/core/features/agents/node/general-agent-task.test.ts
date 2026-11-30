import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { formatSkillHubContext } from '@ply/builtin-skills';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createGeneralAgentTaskRunner } from './general-agent-task';

let root: string;
let home: string;
let file: string;
let capture: string;
const getSkillHubContext = (provider: string) =>
  formatSkillHubContext(provider, [
    {
      id: 'sample',
      displayName: '测试技能',
      description: '示例技能',
      content: '只在此测试中提供的参考。',
    },
  ]);
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'ply-general-agent-test-'));
  home = join(root, 'account');
  file = join(root, 'test-agent');
  capture = join(home, 'call.json');
  await mkdir(home);
});
afterEach(() => rm(root, { recursive: true, force: true }));

async function fake(script: string) {
  await writeFile(
    file,
    '#!' +
      process.execPath +
      '\n' +
      [
        "const { writeFileSync } = require('node:fs');",
        "process.stdin.setEncoding('utf8');",
        "let prompt = '';",
        "process.stdin.on('data', (chunk) => { prompt += chunk; });",
        'const emit = (event) => console.log(JSON.stringify(event));',
        "process.stdin.on('end', () => {",
        'const { CODEX_HOME, CLAUDE_CONFIG_DIR, PLY_GENERAL_MODEL_HEADER_1 } = process.env;',
        'writeFileSync(' +
          JSON.stringify(capture) +
          ', JSON.stringify({argv: process.argv.slice(2), cwd: process.cwd(), prompt, CODEX_HOME, CLAUDE_CONFIG_DIR, PLY_GENERAL_MODEL_HEADER_1}));',
        script,
        '});',
      ].join('\n'),
    { mode: 0o700 }
  );
  await chmod(file, 0o700);
}

function runner(overrides?: Partial<Parameters<typeof createGeneralAgentTaskRunner>[0]>) {
  return createGeneralAgentTaskRunner({
    getSkillHubContext,
    resolveProvider: async () => ({
      file,
      env: {
        CODEX_HOME: home,
        CLAUDE_CONFIG_DIR: home,
        OPENAI_API_KEY: undefined,
        CODEX_API_KEY: undefined,
        CODEX_CONFIG: undefined,
        MODEL_PROVIDER: undefined,
        CODEX_MODEL_PROVIDER: undefined,
        CODEX_PROFILE: undefined,
        AZURE_OPENAI_ENDPOINT: undefined,
        OPENAI_API_BASE: undefined,
        OPENAI_BASE_URL: undefined,
      },
    }),
    ...overrides,
  });
}

it('runs an otherwise valid task before the first SkillHub synchronization', async () => {
  await fake(`
    emit({type:'item.completed',item:{type:'agent_message',text:'ok'}});
    emit({type:'turn.completed'});
  `);
  const run = runner({ getSkillHubContext: () => undefined });
  await expect(
    run({ execution: { provider: 'codex' }, prompt: '尚未同步技能时的任务' })
  ).resolves.toBe('ok');
  expect(JSON.parse(await readFile(capture, 'utf8')).prompt).toBe('尚未同步技能时的任务');
});

it('uses installed Codex with the actual account home (including Keychain) without reading auth, and restricts tools', async () => {
  await writeFile(
    join(home, 'config.toml'),
    [
      'cli_auth_credentials_store = "keyring"',
      'model_provider = "company"',
      '[model_providers.company]',
      'name = "Corp"',
      'base_url = "https://corp.example.test/v1"',
      'http_headers = { "x-company" = "PRIVATE_HEADER" }',
      'env_key_instructions = "PRIVATE_HINT"',
      '[mcp_servers.unapproved]',
      'command = "/must-not-run"',
    ].join('\n')
  );
  await fake(`
    emit({type:'item.completed',item:{type:'reasoning',text:'NOT_VISIBLE'}});
    emit({type:'item.completed',item:{type:'agent_message',text:'COMPLETED ANSWER'}});
    emit({type:'turn.completed'});
  `);
  const onResponse = vi.fn();
  const output = await runner()({
    execution: {
      provider: 'codex',
      model: { key: 'model', value: 'codex-test' },
      effort: { key: 'reasoning_effort', value: 'high' },
    },
    prompt: '敏感任务正文，只通过 stdin',
    onResponse,
  });
  expect(output).toBe('COMPLETED ANSWER');
  expect(onResponse.mock.calls).toEqual([['COMPLETED ANSWER']]);
  const call = JSON.parse(await readFile(capture, 'utf8'));
  expect(call.CODEX_HOME).toBe(home);
  expect(call.cwd).toContain('ply-general-agent-');
  expect(call.prompt).toBe(`${getSkillHubContext('codex')}\n\n敏感任务正文，只通过 stdin`);
  expect(call.argv.join(' ')).not.toContain('只在此测试中提供的参考');
  expect(call.PLY_GENERAL_MODEL_HEADER_1).toBe('PRIVATE_HEADER');
  expect(call.argv).toEqual(
    expect.arrayContaining([
      '--ignore-user-config',
      '--ignore-rules',
      '--ephemeral',
      '--sandbox=read-only',
      'approval_policy="never"',
      'shell_tool',
      'mcp_servers={}',
      'model="codex-test"',
      'model_reasoning_effort="high"',
      'cli_auth_credentials_store="keyring"',
    ])
  );
  expect(call.argv.join(' ')).toContain('https://corp.example.test/v1');
  expect(call.argv.join(' ')).not.toMatch(/PRIVATE_HEADER|PRIVATE_HINT|敏感任务正文|must-not-run/);
});

it('streams only Claude text delta and preserves the standard provider account directory', async () => {
  await fake(`
    emit({type:'stream_event', event:{type:'content_block_delta',index:0,delta:{type:'thinking_delta',thinking:'SECRET'}}});
    emit({type:'stream_event', event:{type:'content_block_delta',index:1,delta:{type:'text_delta',text:'第一行'}}});
    emit({type:'stream_event', event:{type:'content_block_delta',index:1,delta:{type:'text_delta',text:'\\n第二行'}}});
    emit({type:'result',subtype:'success',result:'第一行\\n第二行'});
  `);
  const onResponse = vi.fn();
  await expect(
    runner()({
      execution: {
        provider: 'claude',
        model: { key: 'model', value: 'opus[1m]' },
        effort: { key: 'effort', value: 'medium' },
      },
      prompt: 'Claude 任务',
      onResponse,
    })
  ).resolves.toBe('第一行\n第二行');
  expect(onResponse.mock.calls).toEqual([['第一行'], ['第一行\n第二行']]);
  const call = JSON.parse(await readFile(capture, 'utf8'));
  expect(call.CLAUDE_CONFIG_DIR).toBe(home);
  expect(call.prompt).toBe(`${getSkillHubContext('claude')}\n\nClaude 任务`);
  expect(call.argv.join(' ')).not.toContain('只在此测试中提供的参考');
  expect(call.argv).toEqual(
    expect.arrayContaining([
      '--safe-mode',
      '--restricted',
      '--strict-mcp-config',
      '--tools',
      '',
      '--no-session-persistence',
      '--model=opus[1m]',
      '--effort=medium',
    ])
  );
  expect(call.argv).not.toContain('--bare'); // It turns off OAuth/Keychain.
});

it('reports authentication without exposing CLI output or accepting an incomplete result', async () => {
  await fake(`
    emit({type:'item.completed',item:{type:'agent_message',text:'PREVIEW'}});
    emit({type:'turn.failed',error:{message:'API 401: SECRET_TOKEN'}});
    process.exitCode = 1;
  `);
  await expect(
    runner()({ execution: { provider: 'codex' }, prompt: 'nothing' })
  ).rejects.toMatchObject({
    code: 'SCOPE_DENIED',
    message: expect.not.stringContaining('SECRET_TOKEN'),
  });
});

it('aborts a running CLI even after a response frame, and rejects instead of saving it as a result', async () => {
  await fake(`
    emit({type:'item.completed',item:{type:'agent_message',text:'PREVIEW'}});
    setInterval(() => {}, 1000);
  `);
  const controller = new AbortController();
  const reason = new Error('手工停止');
  const onResponse = vi.fn(() => controller.abort(reason));
  await expect(
    runner()({
      execution: { provider: 'codex' },
      prompt: 'wait',
      signal: controller.signal,
      onResponse,
    })
  ).rejects.toBe(reason);
  expect(onResponse).toHaveBeenCalledOnce();
});

it('only prepares approved tools for Codex, never falls back when a private document needs access', async () => {
  await fake(`
    emit({type:'item.completed',item:{type:'agent_message',text:'ok'}});
    emit({type:'turn.completed'});
  `);
  const resolveCodexTools = vi.fn(
    async (_input: { mcpTools: string; currentMcpTools: string }) => ({
      availability: '已核实工具',
      approvedToolCount: 1,
      config: {
        mcp_servers: {
          'private-doc': { url: 'https://internal.example.test/rpc', enabled_tools: ['read'] },
        },
      },
      env: {},
    })
  );
  const research = {
    mcpTools: 'private-doc:read',
    currentMcpTools: 'private-doc:read',
    requiresDocumentTool: true,
  };
  await expect(
    runner({ resolveCodexTools })({
      execution: { provider: 'claude' },
      prompt: 'private',
      research,
    })
  ).rejects.toMatchObject({ code: 'SCOPE_DENIED' });
  expect(resolveCodexTools).not.toHaveBeenCalled();
  await expect(readFile(capture, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(
    runner({
      resolveCodexTools: async () => {
        throw Object.assign(new Error('sensitive tool settings'), { code: 'SCOPE_DENIED' });
      },
    })({ execution: { provider: 'codex' }, prompt: 'private', research })
  ).rejects.toMatchObject({
    code: 'SCOPE_DENIED',
    message: expect.not.stringContaining('sensitive tool settings'),
  });

  await expect(
    runner({ resolveCodexTools })({ execution: { provider: 'codex' }, prompt: 'private', research })
  ).resolves.toBe('ok');
  const grant = resolveCodexTools.mock.calls[0];
  expect(grant?.[0].mcpTools).toBe(research.mcpTools);
  expect(grant?.[0].currentMcpTools).toBe(research.currentMcpTools);
  const call = JSON.parse(await readFile(capture, 'utf8'));
  expect(call.prompt).toBe(`${getSkillHubContext('codex')}\n\n已核实工具\n\nprivate`);
  expect(call.argv.join(' ')).toContain('"enabled_tools" = ["read"]');
});

it('rejects an unsafe agent selection and ambiguous gateway routing before sending content', async () => {
  await fake("throw new Error('must not run')");
  const run = runner();
  await expect(
    run({
      execution: { provider: 'claude', model: { key: 'model', value: '--tools=default' } },
      prompt: 'secret',
    })
  ).rejects.toMatchObject({ code: 'INVALID_CONFIG' });
  await writeFile(join(home, 'config.toml'), 'profile = "corporate-profile"\n');
  await expect(run({ execution: { provider: 'codex' }, prompt: 'secret' })).rejects.toMatchObject({
    code: 'INVALID_CONFIG',
  });
  await expect(readFile(capture, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
});
