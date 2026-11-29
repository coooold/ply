import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { parse, type TomlTableWithoutBigInt as Table } from 'smol-toml';
export class CodexProviderRouteAccessError extends Error {
  readonly code = 'SCOPE_DENIED';
}

const routeError = () =>
  new Error(
    '无法在隔离会话中确认原 Codex 模型或认证路由。未向其他服务发送需求；请检查 Codex 提供方设置后重试。'
  );

const isTable = (value: unknown): value is Table =>
  value !== null && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date);

async function readConfig(home: string): Promise<Table> {
  const file = await open(
    join(home, 'config.toml'),
    constants.O_RDONLY | constants.O_NONBLOCK
  ).catch((error: unknown) => {
    if (error instanceof Error && 'code' in error) {
      if (error.code === 'ENOENT') return;
      if (error.code === 'EACCES' || error.code === 'EPERM')
        throw new CodexProviderRouteAccessError(
          '无法读取 Codex 提供方配置。请检查文件读取权限后重试。'
        );
    }
    throw routeError();
  });
  if (!file) return {};
  try {
    const stat = await file.stat();
    const limit = 1_048_576;
    if (!stat.isFile() || stat.size > limit) throw routeError();
    const buffer = Buffer.alloc(stat.size + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await file.read(buffer, length, buffer.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    // A changing/truncated config must not silently switch the destination.
    if (length !== stat.size) throw routeError();
    return parse(buffer.subarray(0, length).toString('utf8'), { integersAsBigInt: false });
  } catch {
    // A parser error can include configuration text or credentials.
    throw routeError();
  } finally {
    await file.close();
  }
}

function endpoint(value: unknown) {
  if (typeof value !== 'string') throw routeError();
  try {
    const url = new URL(value);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password)
      throw routeError();
  } catch {
    throw routeError();
  }
  return value;
}

/** Project the model destination, not the user's tools, hooks, launch commands or global config. */
export async function resolveCodexProviderRoute(input: {
  sourceHome: string;
  keepAuthStore?: boolean;
  providerEnv?: Readonly<Record<string, string | undefined>>;
  processEnv?: Readonly<Record<string, string | undefined>>;
}): Promise<{ config: Table; env: Record<string, string> }> {
  const source = await readConfig(input.sourceHome);
  const env = { ...(input.processEnv ?? process.env), ...input.providerEnv };
  // Do not silently change routing when the adapter was launched with another
  // config/profile or an unrecognised backend. A fresh CODEX_HOME can't inherit those.
  if (
    source.profile ||
    env.CODEX_PROFILE ||
    env.MODEL_PROVIDER ||
    env.CODEX_MODEL_PROVIDER ||
    env.AZURE_OPENAI_ENDPOINT ||
    env.OPENAI_API_BASE ||
    (env.CODEX_CONFIG && env.CODEX_CONFIG.trim() !== '{}')
  )
    throw routeError();
  const config: Table = {};
  const forwarded: Record<string, string> = {};
  if (input.keepAuthStore && source.cli_auth_credentials_store !== undefined) {
    const type = source.cli_auth_credentials_store;
    if (type !== 'file' && type !== 'keyring' && type !== 'auto') throw routeError();
    config.cli_auth_credentials_store = type;
  }
  for (const key of ['model', 'model_provider', 'model_reasoning_effort']) {
    if (source[key] !== undefined) {
      if (typeof source[key] !== 'string' || !source[key].trim()) throw routeError();
      config[key] = source[key];
    }
  }
  for (const key of ['chatgpt_base_url', 'openai_base_url']) {
    if (source[key] !== undefined) config[key] = endpoint(source[key]);
  }
  if (env.OPENAI_BASE_URL) forwarded.OPENAI_BASE_URL = endpoint(env.OPENAI_BASE_URL);
  for (const key of ['OPENAI_API_KEY', 'CODEX_API_KEY', 'OPENAI_ORG_ID', 'OPENAI_PROJECT_ID']) {
    if (env[key]) forwarded[key] = env[key];
  }
  const id = config.model_provider ?? 'openai';
  if (typeof id !== 'string') throw routeError();
  const providers = source.model_providers;
  if (providers !== undefined && !isTable(providers)) throw routeError();
  const selected = providers && Object.hasOwn(providers, id) ? providers[id] : undefined;
  if (!selected && id === 'openai') return { config, env: forwarded };
  if (!isTable(selected) || !selected.base_url) throw routeError();
  const projected: Table = { base_url: endpoint(selected.base_url) };
  // Preserve static routing, headers and query parameters for the *selected*
  // provider. Unknown auth mechanisms (e.g. an executable) are not transferable.
  const allowed = new Set([
    'base_url',
    'name',
    'wire_api',
    'requires_openai_auth',
    'env_key',
    'env_key_instructions',
    'env_http_headers',
    'http_headers',
    'query_params',
    'supports_websockets',
    'request_max_retries',
    'stream_max_retries',
    'stream_idle_timeout_ms',
  ]);
  if (Object.keys(selected).some((key) => !allowed.has(key))) throw routeError();
  let counter = 0;
  function credential(key: unknown) {
    if (typeof key !== 'string' || !/^[A-Z_][A-Z0-9_]*$/i.test(key)) throw routeError();
    if (!env[key])
      throw new CodexProviderRouteAccessError(
        '隔离需求分析无法使用模型服务所需的凭据。请检查提供方配置后重试。'
      );
    const alias = 'PLY_RESEARCH_MODEL_VALUE_' + ++counter;
    forwarded[alias] = env[key];
    return alias;
  }
  for (const [key, value] of Object.entries(selected)) {
    if (key === 'base_url') continue;
    if (key === 'env_key') projected[key] = credential(value);
    else if (key === 'env_http_headers' || key === 'http_headers' || key === 'query_params') {
      if (!isTable(value) || Object.values(value).some((entry) => typeof entry !== 'string'))
        throw routeError();
      projected[key] =
        key === 'env_http_headers'
          ? Object.fromEntries(
              Object.entries(value).map(([header, name]) => [header, credential(name)])
            )
          : value;
    } else if (
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean'
    ) {
      projected[key] = value;
    } else throw routeError();
  }
  config.model_providers = { [id]: projected };
  return { config, env: forwarded };
}
