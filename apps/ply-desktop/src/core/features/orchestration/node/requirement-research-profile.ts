import { constants } from 'node:fs';
import { lstat, mkdtemp, open, readdir, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import type { HostRuntimesClient } from '@ply/core/services/runtime-broker/api';
import { parse, stringify } from 'smol-toml';
import { PluginError } from '../api/plugins/protocol';
import { resolveResearchRoute } from './requirement-research-route';

type AgentConfig = Pick<HostRuntimesClient['agentConfig'], 'listMcpForAgent'>;
type ResearchServer = {
  name: string;
  transport: 'http' | 'stdio';
  enabled?: boolean;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  url?: string;
  headers?: Record<string, string>;
};

const ACL_ENTRY = /^([a-z\d_-]{1,80}):([a-z\d_.-]{1,80})$/i;
const MAX_GRANTS = 32;
const AUTH_LIMIT = 1024 * 1024;
const PROFILE_PREFIX = 'ply-requirement-profile-';

function approvedMcpTools(text: string) {
  const grants = new Map<string, Set<string>>();
  const lines = text
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length > MAX_GRANTS) throw new Error('需求调研最多允许 32 条只读工具授权。');
  for (const line of lines) {
    const parts = ACL_ENTRY.exec(line);
    if (!parts) throw new Error('请在需求分析插件设置中按每行“服务器名:只读工具名”填写授权。');
    const [, server, tool] = parts;
    const granted = grants.get(server) ?? new Set<string>();
    granted.add(tool);
    grants.set(server, granted);
  }
  return grants;
}

function nativeSettings(server: ResearchServer, enabledTools: string[]) {
  if (server.enabled === false) return undefined;
  const allowed = { enabled: true, enabled_tools: enabledTools };
  if (server.transport === 'http' && server.url) {
    let url: URL;
    try {
      url = new URL(server.url);
    } catch {
      return undefined;
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined;
    if (url.username || url.password) return undefined;
    return {
      ...allowed,
      url: server.url,
      ...(server.headers && { http_headers: server.headers }),
    };
  }
  if (server.transport === 'stdio' && server.command) {
    return {
      ...allowed,
      command: server.command,
      ...(server.args && { args: server.args }),
      ...(server.env && { env: server.env }),
      ...(server.cwd && { cwd: server.cwd }),
    };
  }
  return undefined;
}

async function readBoundedFile(path: string) {
  let file;
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')
      return undefined;
    throw error;
  }
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > AUTH_LIMIT) throw new Error('Codex 配置不可读或超出限制。');
    // Bounded even if the original login file changes after stat.
    const data = Buffer.alloc(stat.size + 1);
    const { bytesRead } = await file.read(data, 0, data.length, 0);
    if (bytesRead !== stat.size) throw new Error('Codex 配置正在变更，请重试。');
    return data.subarray(0, bytesRead);
  } finally {
    await file.close();
  }
}

async function readExistingFileAuth(path: string) {
  try {
    return await readBoundedFile(path);
  } catch {
    // Managed credentials may live in the keychain, or arrive through the provider's
    // existing API-key environment; do not weaken isolation to recover either case.
    return undefined;
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

async function providerMcpPolicies(sourceHome: string) {
  const bytes = await readBoundedFile(join(sourceHome, 'config.toml'));
  return record(bytes?.length ? parse(bytes.toString('utf8')).mcp_servers : undefined) ?? {};
}

function toolPermittedByProvider(name: string, settings: Record<string, unknown> | undefined) {
  if (!settings) return true;
  const enabled = settings.enabled_tools;
  const disabled = settings.disabled_tools;
  return (
    settings.enabled !== false &&
    (!Array.isArray(enabled) || enabled.includes(name)) &&
    (!Array.isArray(disabled) || !disabled.includes(name))
  );
}

function isDeadProcess(id: number) {
  if (id === process.pid) return false;
  try {
    process.kill(id, 0);
    return false;
  } catch (error) {
    return Boolean(error && typeof error === 'object' && 'code' in error && error.code === 'ESRCH');
  }
}

async function retireResearchProfiles() {
  try {
    const directory = tmpdir();
    const directories = await readdir(directory, { withFileTypes: true });
    await Promise.all(
      directories
        .filter((entry) => entry.isDirectory() && entry.name.startsWith(PROFILE_PREFIX))
        .slice(0, 128)
        .map(async ({ name }) => {
          const owner = /^ply-requirement-profile-(\d+)-[a-z\d]{6}$/iu.exec(name);
          if (!owner || !isDeadProcess(Number(owner[1]))) return;
          const target = join(directory, name);
          try {
            const stat = await lstat(target);
            if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0)
              return;
            await rm(target, { force: true, recursive: true });
          } catch {
            // Another cleanup can race us; do not expose paths or secrets in logs.
          }
        })
    );
  } catch {
    // Normal scopes still clean up their own isolated profiles.
  }
}

export type ResearchProfile = {
  env: Record<string, string>;
  availability: string;
  approvedToolCount: number;
  dispose(): Promise<void>;
};

export async function prepareRequirementResearchProfile(input: {
  agentConfig: AgentConfig;
  mcpTools: string;
  currentMcpTools: string;
  signal: AbortSignal;
  providerEnvironment?: Record<string, string>;
  processEnvironment?: NodeJS.ProcessEnv;
  /** Only for injected environment/tests. Never controlled by the node or the model. */
  sourceHome?: string;
}): Promise<ResearchProfile> {
  const grants = approvedMcpTools(input.mcpTools);
  const currentGrants = approvedMcpTools(input.currentMcpTools);
  const providerEnvironment = input.providerEnvironment ?? {};
  const processEnvironment = input.processEnvironment ?? process.env;
  const configuredHome =
    input.sourceHome ?? providerEnvironment.CODEX_HOME ?? processEnvironment.CODEX_HOME;
  if (configuredHome && !isAbsolute(configuredHome))
    throw new Error('无法确认 Codex 配置位置，未发送需求。');
  const sourceHome = configuredHome || join(homedir(), '.codex');
  await retireResearchProfiles();
  const route = await resolveResearchRoute({
    sourceHome,
    providerEnv: providerEnvironment,
    processEnv: processEnvironment,
  });
  const apiEnvironment = { ...route.env };
  const modelProvider = route.config.model_provider;
  const configuredProvider =
    typeof modelProvider === 'string'
      ? record(record(route.config.model_providers)?.[modelProvider])
      : undefined;
  if (
    !apiEnvironment.OPENAI_API_KEY &&
    !apiEnvironment.CODEX_API_KEY &&
    !(
      typeof configuredProvider?.env_key === 'string' && apiEnvironment[configuredProvider.env_key]
    ) &&
    !(configuredProvider?.base_url && configuredProvider.requires_openai_auth === false)
  ) {
    const auth = await readExistingFileAuth(join(sourceHome, 'auth.json'));
    let fileKey: unknown;
    try {
      const account = auth && record(JSON.parse(auth.toString('utf8')));
      if (account && !account.tokens) fileKey = account.OPENAI_API_KEY;
    } catch {
      // Invalid or manager-owned credentials cannot safely be reused.
    }
    if (typeof fileKey !== 'string' || !fileKey.trim())
      throw new PluginError(
        'SCOPE_DENIED',
        '需求分析无法使用当前 Codex 登录凭据。请为原有模型服务配置可用的 API 密钥后重试。'
      );
    apiEnvironment.OPENAI_API_KEY = fileKey;
  }
  const revoked: string[] = [];
  for (const [name, requested] of grants) {
    for (const tool of requested) {
      if (!currentGrants.get(name)?.has(tool)) {
        requested.delete(tool);
        revoked.push(name + ':' + tool);
      }
    }
    if (requested.size === 0) grants.delete(name);
  }
  input.signal.throwIfAborted();
  const listed = grants.size
    ? await input.agentConfig.listMcpForAgent({ providerId: 'codex' }, { signal: input.signal })
    : undefined;
  input.signal.throwIfAborted();

  const nativePolicies = grants.size ? await providerMcpPolicies(sourceHome) : {};
  const servers = Object.fromEntries(
    (listed?.success ? listed.data.servers : []).flatMap((entry) => {
      const tools = grants.get(entry.name);
      if (!tools) return [];
      const policy = Object.hasOwn(nativePolicies, entry.name)
        ? record(nativePolicies[entry.name])
        : undefined;
      const eligibleTools = [...tools].filter((tool) => toolPermittedByProvider(tool, policy));
      if (!eligibleTools.length) return [];
      const settings = nativeSettings(entry, eligibleTools);
      return settings ? [[entry.name, settings] as const] : [];
    })
  );
  const approved = new Map(Object.entries(servers));
  const names = [...approved].flatMap(([server, value]) =>
    value.enabled_tools.map((tool) => server + ':' + tool)
  );
  const omitted = [...grants.keys()].filter((server) => !approved.has(server));
  const availability = [
    names.length
      ? '本会话唯一获准的 MCP 工具（能否读取以实际调用结果为准）：' + names.join('、')
      : '未获准使用任何知识库或文档 MCP 工具。不要声称已查询；如缺少业务信息可以提问；若读取必需文档受到授权阻止，返回权限错误。',
    ...(omitted.length > 0
      ? ['以下授权所指服务器不可用、未配置或已禁用：' + omitted.join('、')]
      : []),
    ...(revoked.length ? ['当前设置未授权的工具不会使用：' + revoked.join('、')] : []),
  ].join('\n');

  // No user paths, arbitrary tools, global Codex config, or credentials are forwarded to the
  // harness. Set a separate provider home (not the model's working directory) to avoid inheriting
  // global user and project MCP servers. The runtime must also skip its normal MCP injection.
  const home = await mkdtemp(join(tmpdir(), PROFILE_PREFIX + process.pid + '-'));
  const dispose = () => rm(home, { force: true, recursive: true });
  try {
    await writeFile(
      join(home, 'config.toml'),
      stringify({
        ...route.config,
        cli_auth_credentials_store: 'file',
        approval_policy: 'never',
        sandbox_mode: 'read-only',
        web_search: 'disabled',
        features: {
          apps: false,
          browser_annotation_api: false,
          browser_use: false,
          browser_use_external: false,
          browser_use_full_cdp_access: false,
          computer_use: false,
          hooks: false,
          image_generation: false,
          multi_agent: false,
          plugins: false,
          remote_plugin: false,
          shell_tool: false,
          skill_mcp_dependency_install: false,
          unified_exec: false,
          view_image: false,
        },
        mcp_servers: servers,
      }),
      { flag: 'wx', mode: 0o600 }
    );
    input.signal.throwIfAborted();
    return {
      // codex-acp otherwise accepts an inherited implicit login payload, including its data
      // in adapter diagnostics. This session may only use the checked model credentials.
      env: { ...apiEnvironment, CODEX_HOME: home, CODEX_CONFIG: '{}', DEFAULT_AUTH_REQUEST: '' },
      availability,
      approvedToolCount: names.length,
      dispose,
    };
  } catch (error) {
    await dispose();
    throw error;
  }
}
