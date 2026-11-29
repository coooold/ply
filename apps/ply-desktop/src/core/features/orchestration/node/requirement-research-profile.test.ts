import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HostRuntimesClient } from '@ply/core/services/runtime-broker/api';
import { ok } from '@ply/shared';
import { parse } from 'smol-toml';
import { describe, expect, it, vi } from 'vitest';
import { prepareRequirementResearchProfile } from './requirement-research-profile';

const signal = new AbortController().signal;
const processEnvironment = {};
const listMcpForAgent = () => vi.fn<HostRuntimesClient['agentConfig']['listMcpForAgent']>();

describe('需求调研专用 Codex 配置', () => {
  it('同时要求节点授权、实时授权及已启用配置，且不继承其它本地可执行工具', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ply-research-profile-test-'));
    const login = join(root, 'login');
    await mkdir(login);
    await writeFile(
      join(login, 'auth.json'),
      JSON.stringify({ OPENAI_API_KEY: 'fixture-api-key' })
    );
    await writeFile(
      join(login, 'config.toml'),
      [
        'model = "should-not-be-inherited"',
        '[mcp_servers.docs]',
        'disabled_tools = ["native_disabled"]',
      ].join('\n')
    );
    const list = listMcpForAgent().mockResolvedValue(
      ok({
        servers: [
          {
            name: 'docs',
            transport: 'http',
            url: 'https://docs.invalid/mcp',
            headers: { Authorization: 'Bearer not-for-prompt' },
            providers: ['codex'],
          },
          {
            name: 'disabled',
            transport: 'stdio',
            command: 'false',
            enabled: false,
            providers: ['codex'],
          },
          { name: 'other', transport: 'stdio', command: 'false', providers: ['codex'] },
        ],
      })
    );
    try {
      const profile = await prepareRequirementResearchProfile({
        agentConfig: { listMcpForAgent: list },
        mcpTools:
          'docs:read_document\ndocs:write_document\ndocs:native_disabled\ndisabled:read_document',
        currentMcpTools:
          'docs:read_document\ndocs:native_disabled\ndisabled:read_document\nother:retrieve',
        signal,
        processEnvironment,
        providerEnvironment: { OPENAI_BASE_URL: 'https://model.invalid/v1' },
        sourceHome: login,
      });
      try {
        const home = profile.env.CODEX_HOME;
        expect(home).not.toBe(login);
        expect(profile.env.CODEX_CONFIG).toBe('{}');
        expect(profile.env.DEFAULT_AUTH_REQUEST).toBe('');
        expect((await stat(home)).mode & 0o077).toBe(0);
        await expect(stat(join(home, 'auth.json'))).rejects.toMatchObject({ code: 'ENOENT' });
        expect(profile.env.OPENAI_API_KEY).toBe('fixture-api-key');
        expect(profile.env.OPENAI_BASE_URL).toBe('https://model.invalid/v1');
        expect((await stat(join(home, 'config.toml'))).mode & 0o077).toBe(0);
        const config = parse(await readFile(join(home, 'config.toml'), 'utf8'));
        expect(config.model).toBe('should-not-be-inherited');
        expect(config).toEqual(
          expect.objectContaining({
            approval_policy: 'never',
            sandbox_mode: 'read-only',
            web_search: 'disabled',
            features: expect.objectContaining({
              apps: false,
              shell_tool: false,
              unified_exec: false,
              plugins: false,
            }),
            mcp_servers: {
              docs: {
                enabled: true,
                enabled_tools: ['read_document'],
                url: 'https://docs.invalid/mcp',
                http_headers: { Authorization: 'Bearer not-for-prompt' },
              },
            },
          })
        );
        expect(profile.availability).toContain('docs:read_document');
        expect(profile.availability).toContain('当前设置未授权的工具不会使用：docs:write_document');
        expect(profile.availability).not.toContain('not-for-prompt');
      } finally {
        await profile.dispose();
      }
      await expect(stat(profile.env.CODEX_HOME)).rejects.toMatchObject({ code: 'ENOENT' });
      expect(list).toHaveBeenCalledExactlyOnceWith({ providerId: 'codex' }, { signal });
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it('不能确认企业模型接收方时不枚举工具或启动模型', async () => {
    const list = listMcpForAgent();
    await expect(
      prepareRequirementResearchProfile({
        agentConfig: { listMcpForAgent: list },
        mcpTools: 'docs:read_document',
        currentMcpTools: 'docs:read_document',
        providerEnvironment: { CODEX_CONFIG: '{"model_provider":"custom"}' },
        processEnvironment,
        signal,
      })
    ).rejects.toThrow('未向其他服务发送需求');
    expect(list).not.toHaveBeenCalled();
  });

  it('不复制或轮转用户正在使用的 OAuth 登录文件', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ply-research-profile-oauth-'));
    const list = listMcpForAgent();
    try {
      const content = JSON.stringify({ tokens: { refresh_token: 'managed-fixture' } });
      await writeFile(join(root, 'auth.json'), content);
      await expect(
        prepareRequirementResearchProfile({
          agentConfig: { listMcpForAgent: list },
          mcpTools: '',
          currentMcpTools: '',
          processEnvironment,
          sourceHome: root,
          signal,
        })
      ).rejects.toMatchObject({
        code: 'SCOPE_DENIED',
        message: expect.stringContaining('登录凭据'),
      });
      expect(await readFile(join(root, 'auth.json'), 'utf8')).toBe(content);
      expect(list).not.toHaveBeenCalled();
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it('冻结模板不能授予当前设置中不存在的权限，拒绝通配符', async () => {
    const list = listMcpForAgent();
    await expect(
      prepareRequirementResearchProfile({
        agentConfig: { listMcpForAgent: list },
        mcpTools: 'docs:*',
        currentMcpTools: '',
        signal,
      })
    ).rejects.toThrow('每行');
    const profile = await prepareRequirementResearchProfile({
      agentConfig: { listMcpForAgent: list },
      mcpTools: 'docs:read_document',
      currentMcpTools: '',
      signal,
      processEnvironment,
      providerEnvironment: { OPENAI_API_KEY: 'fixture-api-key' },
      sourceHome: join(tmpdir(), 'nonexistent-requirement-login'),
    });
    try {
      expect(
        parse(await readFile(join(profile.env.CODEX_HOME, 'config.toml'), 'utf8')).mcp_servers
      ).toEqual({});
      expect(profile.availability).toContain('未获准使用任何');
      expect(list).not.toHaveBeenCalled();
    } finally {
      await profile.dispose();
    }
  });
});
