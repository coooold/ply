import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { resolveCodexProviderRoute } from './codex-provider-route';

let sourceHome: string;
beforeEach(async () => {
  sourceHome = await mkdtemp(join(tmpdir(), 'ply-research-route-test-'));
});
afterEach(async () => rm(sourceHome, { recursive: true, force: true }));

it('projects only the effective enterprise model route and its referenced auth, never tool config', async () => {
  await writeFile(
    join(sourceHome, 'config.toml'),
    [
      'model_provider = "company"',
      'model = "internal-model"',
      '[model_providers.company]',
      'name = "Company"',
      'base_url = "https://gateway.example.test/responses"',
      'env_key = "COMPANY_KEY"',
      'env_http_headers = { tenant = "TENANT" }',
      '[mcp_servers.unapproved]',
      'command = "/not-forwarded"',
    ].join('\n')
  );
  const route = await resolveCodexProviderRoute({
    sourceHome,
    processEnv: { COMPANY_KEY: 'old', TENANT: 'org', UNRELATED: 'private' },
    providerEnv: { COMPANY_KEY: 'new' },
  });
  expect(route.config).toEqual({
    model_provider: 'company',
    model: 'internal-model',
    model_providers: {
      company: {
        name: 'Company',
        base_url: 'https://gateway.example.test/responses',
        env_key: 'PLY_RESEARCH_MODEL_VALUE_1',
        env_http_headers: { tenant: 'PLY_RESEARCH_MODEL_VALUE_2' },
      },
    },
  });
  expect(route.env).toEqual({
    PLY_RESEARCH_MODEL_VALUE_1: 'new',
    PLY_RESEARCH_MODEL_VALUE_2: 'org',
  });
});

it.each([
  'model_provider = "missing"',
  'profile = "work"',
  'model_provider = "local"\n[model_providers.local]\nbase_url = "not a URL"',
  'model_provider = "local"\n[model_providers.local]\nbase_url = "https://example.test"\n[model_providers.local.auth]\ncommand = "login"',
])('never silently falls back to another data recipient', async (toml) => {
  await writeFile(join(sourceHome, 'config.toml'), toml);
  await expect(resolveCodexProviderRoute({ sourceHome, processEnv: {} })).rejects.toThrow(
    '未向其他服务发送'
  );
});

it('retains explicit API base overrides and refuses indeterminate adapter overrides', async () => {
  await expect(
    resolveCodexProviderRoute({
      sourceHome,
      processEnv: {},
      providerEnv: { OPENAI_BASE_URL: 'https://proxy.example.test/v1' },
    })
  ).resolves.toEqual({ config: {}, env: { OPENAI_BASE_URL: 'https://proxy.example.test/v1' } });
  await expect(
    resolveCodexProviderRoute({
      sourceHome,
      processEnv: { CODEX_CONFIG: '{"model_provider":"other"}' },
    })
  ).rejects.toThrow('模型');
});

it('refuses an adapter-specific MODEL_PROVIDER override rather than falling back to OpenAI', async () => {
  await expect(
    resolveCodexProviderRoute({ sourceHome, processEnv: { MODEL_PROVIDER: 'company' } })
  ).rejects.toThrow('未向其他服务发送');
});

it('缺少已选提供方的认证变量时返回权限错误而不泄漏变量名', async () => {
  await writeFile(
    join(sourceHome, 'config.toml'),
    [
      'model_provider = "local"',
      '[model_providers.local]',
      'base_url = "https://example.test"',
      'env_key = "PRIVATE_MODEL_VARIABLE"',
    ].join('\n')
  );
  await expect(resolveCodexProviderRoute({ sourceHome, processEnv: {} })).rejects.toMatchObject({
    code: 'SCOPE_DENIED',
    message: expect.not.stringContaining('PRIVATE_MODEL_VARIABLE'),
  });
});
