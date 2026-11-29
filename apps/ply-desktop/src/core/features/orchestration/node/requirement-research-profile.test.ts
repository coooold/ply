import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { McpServer } from '@ply/core/primitives/mcp/api';
import type { HostRuntimesClient } from '@ply/core/services/runtime-broker/api';
import { ok } from '@ply/shared';
import { describe, expect, it, vi } from 'vitest';
import { prepareAuthorizedCodexResearch } from './requirement-research-profile';

const signal = new AbortController().signal;
const processEnvironment = {};
const listMcpForAgent = () => vi.fn<HostRuntimesClient['agentConfig']['listMcpForAgent']>();

describe('通用 Codex 任务的文档工具授权', () => {
  it('仅传入三方交集且认证头不上命令参数，不读取或更改 OAuth 文件', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ply-native-research-test-'));
    const auth = '{"tokens":{"refresh_token":"fixture-not-a-real-login"}}\n';
    const config = [
      'model = "not-forwarded"',
      '[mcp_servers.docs]',
      'enabled_tools = ["read", "revoked"]',
      'disabled_tools = ["native_denied"]',
      '[mcp_servers.disabled]',
      'enabled = false',
    ].join('\n');
    const list = listMcpForAgent().mockResolvedValue(
      ok({
        servers: [
          {
            name: 'docs',
            transport: 'http',
            url: 'https://docs.invalid/mcp',
            headers: { Authorization: 'Bearer fixture-header-secret' },
            providers: ['codex'],
          },
          {
            name: 'stdio',
            transport: 'stdio',
            command: '-fixture-cmd',
            args: ['fixture-secret-argument'],
            env: { AUTH: 'fixture-secret-variable' },
            providers: ['codex'],
          },
          {
            name: 'query',
            transport: 'http',
            url: 'https://docs.invalid/mcp?auth=fixture-secret-query',
            providers: ['codex'],
          },
          {
            name: 'disabled',
            transport: 'http',
            url: 'https://docs.invalid/disabled',
            providers: ['codex'],
          },
          {
            name: 'not_locked',
            transport: 'http',
            url: 'https://docs.invalid/skip',
            providers: ['codex'],
          },
        ],
      })
    );
    try {
      await writeFile(join(root, 'auth.json'), auth);
      await writeFile(join(root, 'config.toml'), config);
      const tools = await prepareAuthorizedCodexResearch({
        agentConfig: { listMcpForAgent: list },
        mcpTools:
          'docs:read\ndocs:revoked\ndocs:native_denied\nstdio:read\nquery:read\ndisabled:read',
        currentMcpTools:
          'docs:read\ndocs:native_denied\nstdio:read\nquery:read\ndisabled:read\nnot_locked:read',
        signal,
        processEnvironment,
        sourceHome: root,
      });
      const argumentName = Object.keys(tools.env)[0];
      expect(argumentName).toMatch(/^PLY_CODEX_MCP_HEADER_[A-F0-9]{32}_1$/u);
      expect(tools.env).toEqual({ [argumentName]: 'Bearer fixture-header-secret' });
      expect(tools.config).toEqual({
        mcp_servers: {
          docs: {
            enabled: true,
            enabled_tools: ['read'],
            url: 'https://docs.invalid/mcp',
            env_http_headers: { Authorization: argumentName },
          },
        },
      });
      expect(tools.approvedToolCount).toBe(1);
      expect(tools.availability).toContain('docs:read');
      expect(tools.availability).not.toContain('fixture-');
      expect(JSON.stringify(tools.config)).not.toContain('fixture-');
      expect(await readFile(join(root, 'config.toml'), 'utf8')).toBe(config);
      expect(await readFile(join(root, 'auth.json'), 'utf8')).toBe(auth);
      expect(list).toHaveBeenCalledExactlyOnceWith({ providerId: 'codex' }, { signal });
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it('默认使用即将启动的账号 HOME，并对无效权限配置采取拒绝', async () => {
    const home = await mkdtemp(join(tmpdir(), 'ply-native-research-home-'));
    const config = join(home, '.codex', 'config.toml');
    const list = listMcpForAgent().mockResolvedValue(
      ok({
        servers: [
          {
            name: 'docs',
            transport: 'http',
            url: 'https://docs.invalid/mcp',
            providers: ['codex'],
          },
        ],
      })
    );
    const input = {
      agentConfig: { listMcpForAgent: list },
      mcpTools: 'docs:read',
      currentMcpTools: 'docs:read',
      signal,
      providerEnvironment: { HOME: home },
      processEnvironment: {},
    };
    try {
      await mkdir(join(home, '.codex'));
      await writeFile(config, '[mcp_servers.docs]\nenabled_tools = "malformed"');
      await expect(prepareAuthorizedCodexResearch(input)).resolves.toMatchObject({
        approvedToolCount: 0,
        config: { mcp_servers: {} },
      });
      await writeFile(config, 'mcp_servers = "malformed test-fixture"');
      await expect(prepareAuthorizedCodexResearch(input)).rejects.toMatchObject({
        code: 'SCOPE_DENIED',
        message: '无法核对 Codex 文档工具授权，未发送需求内容。',
      });
      await writeFile(config, '[mcp_servers.docs]\nenabled_tools = ["read"]');
      await expect(prepareAuthorizedCodexResearch(input)).resolves.toMatchObject({
        approvedToolCount: 1,
      });
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform !== 'darwin')(
    '以原生命令运行获准 STDIO，隔离两个服务与模型环境',
    async () => {
      const root = await realpath(await mkdtemp(join(tmpdir(), 'ply-native-stdio-test-')));
      const cwd = join(root, '目录 with spaces');
      const program = join(root, "MCP 'fixture; tool'");
      const injected = join(root, 'should-not-be-created');
      const args = [
        'ascii and 中文',
        'single\' and "double"',
        '$(touch "' + injected + '") ; $HOME',
        '',
        'line\nbreak',
      ];
      const secret = 'fixture stdio token\nwith quotes: ' + String.fromCharCode(34, 39);
      const other = 'other MCP secret';
      const modelKey = 'model secret';
      const list = listMcpForAgent().mockResolvedValue(
        ok<{ servers: McpServer[] }>({
          servers: [
            {
              name: 'one',
              transport: 'stdio',
              command: program,
              cwd,
              args,
              env: { TOOL_SECRET: secret, EMPTY_TOOL_SETTING: '' },
              providers: ['codex'],
            },
            {
              name: 'two',
              transport: 'stdio',
              command: '/usr/bin/true',
              env: { UNRELATED: other },
              providers: ['codex'],
            },
            {
              name: 'bad',
              transport: 'stdio',
              command: program,
              env: { 'bad NAME': 'unsafe field' },
              providers: ['codex'],
            },
          ],
        })
      );
      try {
        await mkdir(cwd);
        await writeFile(
          program,
          [
            '#!/bin/sh',
            'printf "%s\\000" "$PWD" "$TOOL_SECRET" "${EMPTY_TOOL_SETTING-unset}" "${OPENAI_API_KEY-unset}" "${UNRELATED-unset}"',
            'printf "%s\\000" "$(/usr/bin/env)" "$@"',
          ].join('\n') + '\n',
          { mode: 0o700 }
        );
        const tools = await prepareAuthorizedCodexResearch({
          agentConfig: { listMcpForAgent: list },
          mcpTools: 'one:read\ntwo:inspect\nbad:read',
          currentMcpTools: 'one:read\ntwo:inspect\nbad:read',
          signal,
          processEnvironment,
          sourceHome: root,
        });
        expect(tools.approvedToolCount).toBe(2);
        expect(tools.config.mcp_servers).not.toHaveProperty('bad');
        const enabled = (
          tools.config.mcp_servers as Record<
            string,
            {
              command: string;
              args: string[];
              env_vars: string[];
              enabled_tools: string[];
            }
          >
        ).one;
        expect(enabled.command).toBe('/bin/sh');
        expect(enabled.enabled_tools).toEqual(['read']);
        const grants = JSON.stringify(tools.config);
        for (const raw of [program, cwd, secret, other, ...args.filter(Boolean)]) {
          expect(grants).not.toContain(JSON.stringify(raw).slice(1, -1));
        }
        expect(Object.values(tools.env)).toEqual(
          expect.arrayContaining([program, cwd, secret, other, ...args])
        );
        // Deliberately pass more than Codex's scoped env_vars for this server.
        // The real launcher must still clean every unknown inherited value.
        const output = execFileSync(enabled.command, enabled.args, {
          cwd: root,
          encoding: 'utf8',
          env: {
            ...tools.env,
            PATH: '/usr/bin:/bin',
            OPENAI_API_KEY: modelKey,
            PLY_GENERAL_MODEL_HEADER_1: modelKey,
          },
        }).split('\0');
        const [actualCwd, actualSecret, empty, model, unrelated, environment, ...actualArgs] =
          output;
        expect(actualCwd).toBe(cwd);
        expect(actualSecret).toBe(secret);
        expect(empty).toBe('');
        expect(model).toBe('unset');
        expect(unrelated).toBe('unset');
        expect(environment).not.toContain(modelKey);
        expect(environment).not.toContain(other);
        expect(environment).not.toContain('PLY_CODEX_MCP_');
        expect(actualArgs).toEqual([...args, '']);
        await expect(readFile(injected, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    }
  );

  it('授权撤销、通配符或取消时不枚举工具', async () => {
    const list = listMcpForAgent();
    const input = {
      agentConfig: { listMcpForAgent: list },
      mcpTools: 'docs:read',
      currentMcpTools: '',
      signal,
      sourceHome: join(tmpdir(), 'fixture-not-a-real-codex-home'),
    };
    await expect(prepareAuthorizedCodexResearch(input)).resolves.toMatchObject({
      approvedToolCount: 0,
      config: { mcp_servers: {} },
      env: {},
    });
    await expect(prepareAuthorizedCodexResearch({ ...input, mcpTools: 'docs:*' })).rejects.toThrow(
      '每行'
    );
    await expect(
      prepareAuthorizedCodexResearch({
        ...input,
        currentMcpTools: input.mcpTools,
        signal: AbortSignal.abort(new Error('fixture abort')),
      })
    ).rejects.toThrow('fixture abort');
    expect(list).not.toHaveBeenCalled();
  });
});
