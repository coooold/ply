import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { access, open } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import type { HostRuntimesClient } from '@ply/core/services/runtime-broker/api';
import { parse, type TomlTableWithoutBigInt } from 'smol-toml';
import { PluginError } from '../api/plugins/protocol';

type AgentConfig = Pick<HostRuntimesClient['agentConfig'], 'listMcpForAgent'>;
type ResearchServer = {
  transport: 'http' | 'stdio';
  enabled?: boolean;
  url?: string;
  headers?: Record<string, string>;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
};

const ACL_ENTRY = /^([a-z\d_-]{1,80}):([a-z\d_.-]{1,80})$/i;
const MAX_GRANTS = 32;
const CONFIG_LIMIT = 1024 * 1024;
const MAX_STDIO_FIELDS = 32;
const MAX_STDIO_VALUE = 8192;
const MAX_ALIAS_ENV = 64 * 1024;
const SAFE_ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/u;
const PERL = '/usr/bin/perl';

// Native env_vars passes only this server's aliases, and the launcher also
// clears arbitrary inherited settings before exec. Do not use `env KEY=value`
// or a shell substitution for untrusted values: that would expose secrets in
// an intermediate argv or interpret them as code.
const STDIO_EXEC = String.raw`
use strict;
use warnings;
no warnings 'exec';
sub take {
  my ($name) = @_;
  exists $ENV{$name} or exit 126;
  return delete $ENV{$name};
}
my ($command_key, $cwd_key, $argc, @fields) = @ARGV;
my $command = take($command_key);
my $cwd = $cwd_key eq '-' ? undef : take($cwd_key);
my @args = map { take($_) } splice(@fields, 0, $argc);
my %clean = map { exists $ENV{$_} ? ($_ => $ENV{$_}) : () }
  qw(HOME PATH USER LOGNAME SHELL TMPDIR LANG LC_ALL LC_CTYPE);
while (@fields) {
  my ($key, $alias) = splice(@fields, 0, 2);
  $clean{$key} = take($alias);
}
%ENV = %clean;
chdir $cwd or exit 126 if defined $cwd;
exec {$command} $command, @args or exit 127;
`;

function approvedMcpTools(text: string) {
  const grants = new Map<string, Set<string>>();
  const lines = text
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length > MAX_GRANTS)
    throw new PluginError('SCOPE_DENIED', '需求调研最多允许 32 条只读工具授权。');
  for (const line of lines) {
    const parts = ACL_ENTRY.exec(line);
    if (!parts)
      throw new PluginError(
        'SCOPE_DENIED',
        '请在需求分析插件设置中按每行“服务器名:只读工具名”填写授权。'
      );
    const [, server, tool] = parts;
    const granted = grants.get(server) ?? new Set<string>();
    granted.add(tool);
    grants.set(server, granted);
  }
  return grants;
}

function nativeHttpSettings(server: ResearchServer, enabledTools: string[]) {
  if (server.enabled === false || server.transport !== 'http' || !server.url) return undefined;
  let url: URL;
  try {
    url = new URL(server.url);
  } catch {
    return undefined;
  }
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (
    (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    return undefined;
  const headers = Object.entries(server.headers ?? {});
  if (
    headers.some(([key, value]) => !/^[!#$%&'*+.^_`|~\w-]+$/u.test(key) || /[\0\r\n]/u.test(value))
  )
    return undefined;
  return { transport: 'http' as const, url: url.href, headers, enabled_tools: enabledTools };
}

function nativeStdioSettings(server: ResearchServer, enabledTools: string[]) {
  if (server.enabled === false || server.transport !== 'stdio') return undefined;
  const { command, args = [], cwd } = server;
  const env = Object.entries(server.env ?? {});
  if (
    !command?.trim() ||
    command.trimStart().startsWith('-') ||
    (cwd !== undefined && !isAbsolute(cwd)) ||
    args.length > MAX_STDIO_FIELDS ||
    env.length > MAX_STDIO_FIELDS ||
    env.some(([key]) => !SAFE_ENV_KEY.test(key))
  )
    return undefined;
  const values = [command, ...args, ...env.map(([, value]) => value), ...(cwd ? [cwd] : [])];
  if (values.some((value) => value.includes('\0') || Buffer.byteLength(value) > MAX_STDIO_VALUE))
    return undefined;
  return { transport: 'stdio' as const, command, args, cwd, env, enabled_tools: enabledTools };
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
    if (!stat.isFile() || stat.size > CONFIG_LIMIT) throw new Error('Codex 配置不可读或超出限制。');
    // Bound the read even if the configuration changes after stat.
    const data = Buffer.alloc(stat.size + 1);
    const { bytesRead } = await file.read(data, 0, data.length, 0);
    if (bytesRead !== stat.size) throw new Error('Codex 配置正在变更，请重试。');
    return data.subarray(0, bytesRead);
  } finally {
    await file.close();
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    !(value instanceof Date)
    ? (value as Record<string, unknown>)
    : undefined;
}

async function providerMcpPolicies(sourceHome: string) {
  const bytes = await readBoundedFile(join(sourceHome, 'config.toml'));
  const native = bytes?.length ? parse(bytes.toString('utf8')).mcp_servers : undefined;
  const policies = record(native);
  if (native !== undefined && !policies) throw new Error('无效的 Codex 工具权限配置。');
  return policies ?? {};
}

function toolPermittedByProvider(name: string, settings: Record<string, unknown> | undefined) {
  if (!settings) return true;
  const enabled = settings.enabled_tools;
  const disabled = settings.disabled_tools;
  return (
    (settings.enabled === undefined || settings.enabled === true) &&
    (enabled === undefined || (toolList(enabled) && enabled.includes(name))) &&
    (disabled === undefined || (toolList(disabled) && !disabled.includes(name)))
  );
}

function toolList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item: unknown) => typeof item === 'string');
}

type ResearchToolInput = {
  agentConfig: AgentConfig;
  mcpTools: string;
  currentMcpTools: string;
  signal: AbortSignal;
  providerEnvironment?: NodeJS.ProcessEnv;
  processEnvironment?: NodeJS.ProcessEnv;
  /** Only for injected environment/tests. Never controlled by the node or the model. */
  sourceHome?: string;
};

function sourceHomeFor(input: ResearchToolInput) {
  const inherited = { ...(input.processEnvironment ?? process.env), ...input.providerEnvironment };
  const configuredHome = input.sourceHome ?? inherited.CODEX_HOME;
  const home = configuredHome || join(inherited.HOME || homedir(), '.codex');
  if (!isAbsolute(home))
    throw new PluginError('SCOPE_DENIED', '无法确认 Codex 配置位置，未发送需求内容。');
  return home;
}

function intersectMcps(input: Pick<ResearchToolInput, 'mcpTools' | 'currentMcpTools'>) {
  const grants = approvedMcpTools(input.mcpTools);
  const currentGrants = approvedMcpTools(input.currentMcpTools);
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
  return { grants, revoked };
}

async function selectAuthorizedMcps(
  input: ResearchToolInput,
  sourceHome: string,
  { grants }: ReturnType<typeof intersectMcps>
) {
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
      const native = Object.hasOwn(nativePolicies, entry.name)
        ? nativePolicies[entry.name]
        : undefined;
      const policy = record(native);
      if (native !== undefined && !policy) return [];
      const eligibleTools = [...tools].filter((tool) => toolPermittedByProvider(tool, policy));
      if (!eligibleTools.length) return [];
      const settings =
        nativeHttpSettings(entry, eligibleTools) ?? nativeStdioSettings(entry, eligibleTools);
      return settings ? [[entry.name, settings] as const] : [];
    })
  );
  input.signal.throwIfAborted();
  return servers;
}

function describeAuthorizedMcps(
  servers: Record<string, { enabled_tools: string[] }>,
  { grants, revoked }: ReturnType<typeof intersectMcps>
) {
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

  return { availability, approvedToolCount: names.length };
}

export type AuthorizedCodexResearchOptions = {
  config: TomlTableWithoutBigInt;
  env: NodeJS.ProcessEnv;
  availability: string;
  approvedToolCount: number;
};

/**
 * The ordinary authenticated CLI ignores user config and does not load an
 * alternate native profile under that flag. Supply only the explicit grant
 * intersection to its native MCP layer. Static HTTP credentials stay in the
 * child environment. STDIO settings likewise use aliases rather than exposing
 * their command, directory, arguments or configured values to Codex's argv.
 */
export async function prepareAuthorizedCodexResearch(
  input: ResearchToolInput
): Promise<AuthorizedCodexResearchOptions> {
  const scoped = intersectMcps(input);
  const native = await selectAuthorizedMcps(input, sourceHomeFor(input), scoped).catch(() => {
    input.signal.throwIfAborted();
    // Provider configuration parsing and filesystem errors can include credential material.
    throw new PluginError('SCOPE_DENIED', '无法核对 Codex 文档工具授权，未发送需求内容。');
  });
  const env: NodeJS.ProcessEnv = {};
  const nonce = randomUUID().replaceAll('-', '').toUpperCase();
  let counter = 0;
  let aliasBytes = 0;
  const addAlias = (kind: 'HEADER' | 'STDIO', value: string) => {
    const name = `PLY_CODEX_MCP_${kind}_${nonce}_${++counter}`;
    env[name] = value;
    return name;
  };
  const stdioAvailable =
    Object.values(native).some(({ transport }) => transport === 'stdio') &&
    (await access(PERL, constants.X_OK).then(
      () => true,
      () => false
    ));
  input.signal.throwIfAborted();
  const servers = Object.fromEntries(
    Object.entries(native).flatMap<
      readonly [string, TomlTableWithoutBigInt & { enabled_tools: string[] }]
    >(([name, settings]) => {
      if (settings.transport === 'stdio' && !stdioAvailable) return [];
      const values =
        settings.transport === 'http'
          ? settings.headers.map(([, value]) => value)
          : [
              settings.command,
              ...settings.args,
              ...settings.env.map(([, value]) => value),
              ...(settings.cwd ? [settings.cwd] : []),
            ];
      const bytes = values.reduce((size, value) => size + Buffer.byteLength(value) + 80, 0);
      if (aliasBytes + bytes > MAX_ALIAS_ENV) return [];
      aliasBytes += bytes;
      const common = { enabled: true, enabled_tools: settings.enabled_tools };
      if (settings.transport === 'http') {
        return [
          [
            name,
            {
              ...common,
              url: settings.url,
              ...(settings.headers.length && {
                env_http_headers: Object.fromEntries(
                  settings.headers.map(([key, value]) => [key, addAlias('HEADER', value)])
                ),
              }),
            },
          ] as const,
        ];
      }
      const names: string[] = [];
      function alias(value: string) {
        const key = addAlias('STDIO', value);
        names.push(key);
        return key;
      }
      const command = alias(settings.command);
      const cwd = settings.cwd ? alias(settings.cwd) : '-';
      const argv = settings.args.map(alias);
      const toolEnv = settings.env.flatMap(([key, value]) => [key, alias(value)]);
      return [
        [
          name,
          {
            ...common,
            command: '/bin/sh',
            args: [
              '-c',
              'unset PERL5OPT PERL5LIB PERLLIB PERL_UNICODE PERLIO; exec /usr/bin/perl "$@"',
              'ply-stdio-mcp',
              '-f',
              '-e',
              STDIO_EXEC,
              '--',
              command,
              cwd,
              String(argv.length),
              ...argv,
              ...toolEnv,
            ],
            env_vars: names,
          },
        ] as const,
      ];
    })
  );
  return {
    config: { mcp_servers: servers },
    env,
    ...describeAuthorizedMcps(servers, scoped),
  };
}
