import { constants } from 'node:fs';
import { mkdtemp, open, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { createBoundExec, ExecError } from '@ply/core/services/exec/api';
import type { TomlTableWithoutBigInt } from 'smol-toml';
import { generalAgentTaskExecutionSchema } from '@core/primitives/agents/api/general-agent-task-execution';
import { resolveCodexProviderRoute } from '@core/primitives/agents/node/codex-provider-route';
import {
  GeneralAgentTaskError,
  type GeneralAgentTaskInput,
  type GeneralAgentTaskRunner,
} from '../api/general-agent-task';

type Provider = 'codex' | 'claude';
type ToolOptions = {
  availability: string;
  config: TomlTableWithoutBigInt;
  env: NodeJS.ProcessEnv;
  approvedToolCount: number;
};
type Options = {
  getSkillHubContext?(provider: Provider): string | undefined;
  resolveProvider(
    provider: Provider,
    signal: AbortSignal
  ): Promise<{
    file: string;
    env: NodeJS.ProcessEnv;
  }>;
  resolveCodexTools?(input: {
    mcpTools: string;
    currentMcpTools: string;
    providerEnvironment: NodeJS.ProcessEnv;
    signal: AbortSignal;
  }): Promise<ToolOptions>;
  timeoutMs?: number;
};

const TASK_TIMEOUT_MS = 5 * 60_000;
const MAX_PROMPT = 128 * 1024;
const MAX_REPLY = 128 * 1024;
const MAX_EVENT = 512 * 1024;
const MAX_OUTPUT = 4 * 1024 * 1024;
const CONFIG_LIMIT = 1024 * 1024;

// Claude profiles use a trailing context qualifier, for example "opus[1m]".
const safeModel = /^[a-z\d][-a-z\d._:/@]{0,254}(?:\[[a-z\d-]{1,12}\])?$/iu;
const safeEffort = /^[a-z][a-z\d_-]{0,31}$/iu;

const baseKeys = new Set([
  'HOME',
  'USER',
  'LOGNAME',
  'PATH',
  'SHELL',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TMPDIR',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'XDG_CACHE_HOME',
  'XDG_STATE_HOME',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'NODE_EXTRA_CA_CERTS',
  'REQUESTS_CA_BUNDLE',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'NO_PROXY',
  'http_proxy',
  'https_proxy',
  'all_proxy',
  'no_proxy',
]);

const claudeKeys = new Set([
  'CLAUDE_CONFIG_DIR',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_CUSTOM_HEADERS',
  'ANTHROPIC_MODEL',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL',
  'ANTHROPIC_DEFAULT_SONNET_MODEL',
  'ANTHROPIC_DEFAULT_OPUS_MODEL',
  'CLAUDE_CODE_EFFORT_LEVEL',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY',
  'ANTHROPIC_BEDROCK_BASE_URL',
  'ANTHROPIC_VERTEX_BASE_URL',
  'ANTHROPIC_FOUNDRY_BASE_URL',
  'ANTHROPIC_FOUNDRY_RESOURCE',
  'ANTHROPIC_FOUNDRY_API_KEY',
  'AWS_ACCESS_KEY_ID',
  'AWS_SECRET_ACCESS_KEY',
  'AWS_SESSION_TOKEN',
  'AWS_REGION',
  'AWS_DEFAULT_REGION',
  'AWS_PROFILE',
  'AWS_DEFAULT_PROFILE',
  'AWS_CONFIG_FILE',
  'AWS_SHARED_CREDENTIALS_FILE',
  'AWS_BEARER_TOKEN_BEDROCK',
  'CLOUD_ML_REGION',
  'ANTHROPIC_VERTEX_PROJECT_ID',
  'GOOGLE_APPLICATION_CREDENTIALS',
  'GCLOUD_PROJECT',
  'GOOGLE_CLOUD_PROJECT',
]);

function object(input: unknown): Record<string, unknown> | undefined {
  return input !== null && typeof input === 'object' && !Array.isArray(input)
    ? (input as Record<string, unknown>)
    : undefined;
}

function configError(provider: Provider) {
  return new GeneralAgentTaskError(
    'INVALID_CONFIG',
    `无法安全使用 ${provider === 'codex' ? 'Codex' : 'Claude Code'} 的模型服务配置，未发送任务内容。请检查提供方配置后重试。`
  );
}

function selectedEnvironment(env: NodeJS.ProcessEnv, extra?: ReadonlySet<string>) {
  return Object.fromEntries(
    Object.entries(env).filter(
      ([key, value]) => value !== undefined && (baseKeys.has(key) || extra?.has(key))
    )
  );
}

async function readProviderConfig(path: string) {
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK).catch(
    (error: unknown) => {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return;
      throw error;
    }
  );
  if (!file) return;
  try {
    const before = await file.stat();
    if (!before.isFile() || before.size > CONFIG_LIMIT) throw new Error('Invalid config file');
    const bytes = Buffer.alloc(before.size + 1);
    let size = 0;
    while (size < bytes.length) {
      const { bytesRead } = await file.read(bytes, size, bytes.length - size, size);
      if (!bytesRead) break;
      size += bytesRead;
    }
    const after = await file.stat();
    if (
      size !== before.size ||
      after.mtimeMs !== before.mtimeMs ||
      after.ctimeMs !== before.ctimeMs
    )
      throw new Error('Provider config changed');
    return bytes.subarray(0, size).toString('utf8');
  } finally {
    await file.close();
  }
}

function absoluteHome(path: string | undefined, fallback: string, provider: Provider) {
  const candidate = path || fallback;
  if (!isAbsolute(candidate)) throw configError(provider);
  return candidate;
}

type SelectedExecution = { provider: Provider; model?: string; effort?: string };
type AgentLaunch = { env: NodeJS.ProcessEnv; args: string[] };

function requireExecution(execution: GeneralAgentTaskInput['execution']): SelectedExecution {
  const parsed = generalAgentTaskExecutionSchema.safeParse(execution);
  if (!parsed.success)
    throw new GeneralAgentTaskError('INVALID_CONFIG', '请选择有效的 Agent、模型和思考强度。');
  const { provider, model, effort } = parsed.data;
  if (
    (model && (model.key !== 'model' || !safeModel.test(model.value))) ||
    (effort &&
      (effort.key !== (provider === 'codex' ? 'reasoning_effort' : 'effort') ||
        !safeEffort.test(effort.value)))
  )
    throw configError(provider);
  return { provider, model: model?.value, effort: effort?.value };
}

function tomlValue(value: unknown): string {
  if (typeof value === 'string') return JSON.stringify(value).replace(/\u007f/gu, '\\u007f');
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) return '[' + value.map(tomlValue).join(', ') + ']';
  const record = object(value);
  if (record)
    return (
      '{' +
      Object.entries(record)
        .map(([key, v]) => `${tomlValue(key)} = ${tomlValue(v)}`)
        .join(', ') +
      '}'
    );
  throw configError('codex');
}

function endpointWithoutCredentials(value: unknown, provider: Provider) {
  if (typeof value !== 'string') throw configError(provider);
  const url = new URL(value);
  if (
    !['https:', 'http:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw configError(provider);
  return value;
}

async function codexLaunch(
  execution: SelectedExecution,
  inherited: NodeJS.ProcessEnv,
  tools?: ToolOptions
): Promise<AgentLaunch> {
  const home = absoluteHome(
    inherited.CODEX_HOME,
    join(inherited.HOME || homedir(), '.codex'),
    'codex'
  );
  const { config, env } = await resolveCodexProviderRoute({
    sourceHome: home,
    processEnv: inherited,
    keepAuthStore: true,
  });
  for (const key of ['openai_base_url', 'chatgpt_base_url'])
    if (config[key] !== undefined) endpointWithoutCredentials(config[key], 'codex');
  if (env.OPENAI_BASE_URL) endpointWithoutCredentials(env.OPENAI_BASE_URL, 'codex');

  const providers = object(config.model_providers);
  for (const candidate of Object.values(providers ?? {})) {
    const selected = object(candidate);
    if (!selected) throw configError('codex');
    endpointWithoutCredentials(selected.base_url, 'codex');
    // CLI configuration overrides are visible in the process argv. Never put
    // literal header secrets or opaque query-parameter values there.
    if (Object.keys(object(selected.query_params) ?? {}).length) throw configError('codex');
    const staticHeaders = Object.entries(object(selected.http_headers) ?? {});
    const headerEnv = { ...object(selected.env_http_headers) };
    const keySet = new Set(Object.keys(headerEnv).map((key) => key.toLowerCase()));
    for (const [name, value] of staticHeaders) {
      if (typeof value !== 'string' || keySet.has(name.toLowerCase())) throw configError('codex');
      const key = 'PLY_GENERAL_MODEL_HEADER_' + (keySet.size + 1);
      env[key] = value;
      headerEnv[name] = key;
      keySet.add(name.toLowerCase());
    }
    delete selected.http_headers;
    // Human-oriented credential hints aren't needed and should not be copied into argv.
    delete selected.env_key_instructions;
    if (Object.keys(headerEnv).length) selected.env_http_headers = headerEnv;
  }

  // Native CLI isolation preserves the account (file or Keychain) in CODEX_HOME.
  // No credential file is inspected or copied and runtime controls are not inherited.
  const fixed = {
    ...config,
    ...(execution.model && { model: execution.model }),
    ...(execution.effort && { model_reasoning_effort: execution.effort }),
    mcp_servers: tools?.config.mcp_servers ?? {},
    sandbox_mode: 'read-only',
    approval_policy: 'never',
    web_search: 'disabled',
    project_doc_max_bytes: 0,
    analytics: { enabled: false },
  };
  const disabled = [
    'apps',
    'browser_annotation_api',
    'browser_use',
    'browser_use_external',
    'browser_use_full_cdp_access',
    'computer_use',
    'hooks',
    'image_generation',
    'multi_agent',
    'multi_agent_v2',
    'plugins',
    'remote_plugin',
    'shell_tool',
    'shell_snapshot',
    'skill_mcp_dependency_install',
    'unified_exec',
    'view_image',
  ];
  return {
    env: { ...selectedEnvironment(inherited), ...env, ...tools?.env, CODEX_HOME: home },
    args: [
      'exec',
      '--json',
      '--color=never',
      '--ephemeral',
      '--skip-git-repo-check',
      '--ignore-user-config',
      '--ignore-rules',
      '--sandbox=read-only',
      '--enable',
      'skip_host_skill_discovery',
      ...disabled.flatMap((feature) => ['--disable', feature]),
      ...Object.entries(fixed).flatMap(([key, value]) => ['-c', key + '=' + tomlValue(value)]),
      '-',
    ],
  };
}

async function claudeLaunch(
  execution: SelectedExecution,
  inherited: NodeJS.ProcessEnv
): Promise<AgentLaunch> {
  const home = absoluteHome(
    inherited.CLAUDE_CONFIG_DIR,
    join(inherited.HOME || homedir(), '.claude'),
    'claude'
  );
  const raw = await readProviderConfig(join(home, 'settings.json'));
  const settings = raw ? object(JSON.parse(raw)) : {};
  if (
    !settings ||
    settings.apiKeyHelper ||
    settings.awsAuthRefresh ||
    settings.awsCredentialExport ||
    settings.otelHeadersHelper ||
    settings.gcpAuthRefresh
  )
    throw configError('claude');
  const settingsEnv = object(settings.env);
  const env = selectedEnvironment(inherited, claudeKeys);
  for (const [key, value] of Object.entries(settingsEnv ?? {})) {
    if (!(baseKeys.has(key) || claudeKeys.has(key))) {
      // Don't run user-defined environment hooks or silently change the selected backend.
      if (/base_url|api_key|token|provider|route|model|auth/i.test(key))
        throw configError('claude');
      continue;
    }
    if (typeof value !== 'string') throw configError('claude');
    // Ply provider environment settings override values in native settings.
    if (env[key] === undefined) env[key] = value;
  }
  for (const key of [
    'ANTHROPIC_BASE_URL',
    'ANTHROPIC_BEDROCK_BASE_URL',
    'ANTHROPIC_VERTEX_BASE_URL',
    'ANTHROPIC_FOUNDRY_BASE_URL',
  ])
    if (env[key]) endpointWithoutCredentials(env[key], 'claude');
  const model =
    execution.model ?? (typeof settings.model === 'string' ? settings.model : undefined);
  const effort =
    execution.effort ??
    (typeof settings.effortLevel === 'string' ? settings.effortLevel : undefined);
  if ((model && !safeModel.test(model)) || (effort && !safeEffort.test(effort)))
    throw configError('claude');
  return {
    env: { ...env, CLAUDE_CONFIG_DIR: home, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' },
    args: [
      '--print',
      '--verbose',
      '--output-format=stream-json',
      '--include-partial-messages',
      '--safe-mode',
      '--restricted',
      '--tools',
      '',
      '--strict-mcp-config',
      '--no-chrome',
      '--disable-slash-commands',
      '--setting-sources',
      '',
      '--permission-mode=plan',
      '--no-session-persistence',
      ...(model ? ['--model=' + model] : []),
      ...(effort ? ['--effort=' + effort] : []),
    ],
  };
}

function providerError(stderr = '') {
  if (
    /unauthenticated|auth(?:entication)?[_ -](?:required|failed|error)|not logged in|please (?:log in|login|sign in)|\b401\b|invalid[_ -](?:api[_ -]key|grant)/i.test(
      stderr
    )
  )
    return new GeneralAgentTaskError(
      'SCOPE_DENIED',
      'Agent 需要登录或模型服务未授权。请检查当前提供方的登录和模型配置。'
    );
  if (
    /unknown (?:arg(?:ument)?|option|feature)|unexpected argument|unrecognized option/i.test(stderr)
  )
    return new GeneralAgentTaskError(
      'INVALID_CONFIG',
      '当前 Agent 版本不支持受控后台任务。请更新 Agent 后再测试。'
    );
  return new GeneralAgentTaskError(
    'AGENT_TASK_FAILED',
    'Agent 没有成功完成通用任务。请检查配置后重试。'
  );
}

function responseStream(provider: Provider, onResponse?: (text: string) => void) {
  let pending = '';
  let total = 0;
  let answer = '';
  let completed = false;
  let diagnostic = '';
  const parts = new Map<number, string>();
  const setText = (text: string) => {
    if (Buffer.byteLength(text) > MAX_REPLY)
      throw new GeneralAgentTaskError('AGENT_TASK_FAILED', 'Agent 回复超出大小限制。');
    if (text !== answer) {
      answer = text;
      if (answer) onResponse?.(answer);
    }
  };
  function read(line: string) {
    if (!line.trim()) return;
    if (Buffer.byteLength(line) > MAX_EVENT) throw providerError();
    let event: Record<string, unknown> | undefined;
    try {
      event = object(JSON.parse(line));
    } catch {
      // Never include arbitrary stdout, which may contain prompts or credentials.
      diagnostic = diagnostic || line.slice(0, 1024);
      return;
    }
    if (!event) return;
    if (provider === 'codex') {
      const item = object(event.item);
      if (
        item?.type === 'agent_message' &&
        typeof item.text === 'string' &&
        (event.type === 'item.started' ||
          event.type === 'item.updated' ||
          event.type === 'item.completed')
      )
        setText(item.text);
      if (event.type === 'turn.completed') completed = true;
      if (event.type === 'turn.failed') {
        completed = false;
        const failure = object(event.error);
        if (typeof failure?.message === 'string') diagnostic = failure.message.slice(0, 2048);
      }
      if (event.type === 'error' && typeof event.message === 'string')
        diagnostic = event.message.slice(0, 2048);
    } else {
      if (event.type === 'stream_event') {
        const chunk = object(event.event);
        const index = chunk?.index;
        const block = object(chunk?.content_block);
        const delta = object(chunk?.delta);
        if (chunk?.type === 'message_start') parts.clear();
        if (typeof index === 'number' && Number.isInteger(index) && index >= 0 && index < 512) {
          if (
            chunk?.type === 'content_block_start' &&
            block?.type === 'text' &&
            typeof block.text === 'string'
          )
            parts.set(index, block.text);
          if (
            chunk?.type === 'content_block_delta' &&
            delta?.type === 'text_delta' &&
            typeof delta.text === 'string'
          )
            parts.set(index, (parts.get(index) ?? '') + delta.text);
          if (parts.size)
            setText(
              [...parts]
                .sort(([a], [b]) => a - b)
                .map(([, text]) => text)
                .join('')
            );
        }
      }
      if (event.type === 'assistant') {
        const message = object(event.message);
        if (message?.role === 'assistant' && Array.isArray(message.content)) {
          const result = message.content.flatMap((item) => {
            const block = object(item);
            return block?.type === 'text' && typeof block.text === 'string' ? [block.text] : [];
          });
          if (result.length) setText(result.join(''));
        }
      }
      if (event.type === 'result') {
        completed = event.subtype === 'success' && event.is_error !== true;
        if (completed && typeof event.result === 'string') setText(event.result);
        if (!completed && typeof event.result === 'string')
          diagnostic = event.result.slice(0, 2048);
      }
    }
  }
  return {
    push(chunk: string) {
      total += Buffer.byteLength(chunk);
      if (total > MAX_OUTPUT) throw providerError();
      const lines = (pending + chunk).split('\n');
      pending = lines.pop() ?? '';
      if (Buffer.byteLength(pending) > MAX_EVENT) throw providerError();
      for (const line of lines) read(line);
    },
    failure(stderr: string) {
      return providerError([diagnostic, stderr].filter(Boolean).join('\n'));
    },
    finish() {
      read(pending);
      if (!completed) throw providerError(diagnostic);
      if (!answer.trim())
        throw new GeneralAgentTaskError('AGENT_TASK_FAILED', 'Agent 没有返回文本。');
      return answer.trim();
    },
  };
}

export function createGeneralAgentTaskRunner(options: Options): GeneralAgentTaskRunner {
  return async function runGeneralAgentTask(input) {
    const execution = requireExecution(input.execution);
    if (!input.prompt.trim() || Buffer.byteLength(input.prompt) > MAX_PROMPT)
      throw new GeneralAgentTaskError('INVALID_CONFIG', '任务内容为空或超出大小限制。');
    const deadline = AbortSignal.timeout(options.timeoutMs ?? TASK_TIMEOUT_MS);
    const signal = input.signal ? AbortSignal.any([input.signal, deadline]) : deadline;
    let cwd: string | undefined;
    try {
      signal.throwIfAborted();
      const { file, env } = await options.resolveProvider(execution.provider, signal);
      signal.throwIfAborted();
      if (!isAbsolute(file)) throw configError(execution.provider);
      const inherited = { ...process.env, ...env };
      const research = input.research;
      let tools: ToolOptions | undefined;
      if (
        execution.provider === 'codex' &&
        research?.mcpTools.trim() &&
        options.resolveCodexTools
      ) {
        try {
          tools = await options.resolveCodexTools({
            mcpTools: research.mcpTools,
            currentMcpTools: research.currentMcpTools,
            signal,
            providerEnvironment: inherited,
          });
        } catch (error) {
          if (object(error)?.code === 'SCOPE_DENIED')
            throw new GeneralAgentTaskError(
              'SCOPE_DENIED',
              '无法核对 Codex 文档工具授权，未发送任务内容。'
            );
          throw error;
        }
      }
      if (research?.requiresDocumentTool && !tools?.approvedToolCount)
        throw new GeneralAgentTaskError(
          'SCOPE_DENIED',
          '当前通用 Agent 任务没有获准的只读文档工具。请核对 Agent 与已授权的文档工具，或补充可分享的需求正文。'
        );
      const basePrompt = [tools?.availability, input.prompt].filter(Boolean).join('\n\n');
      const context = options.getSkillHubContext?.(execution.provider);
      const promptWithSkills = context ? context + '\n\n' + basePrompt : basePrompt;
      // Optional references must not cause an otherwise valid task to exceed the job budget.
      const prompt =
        Buffer.byteLength(promptWithSkills) <= MAX_PROMPT ? promptWithSkills : basePrompt;
      if (Buffer.byteLength(prompt) > MAX_PROMPT)
        throw new GeneralAgentTaskError('INVALID_CONFIG', '任务内容超出大小限制。');

      let launch: AgentLaunch;
      try {
        launch = await (execution.provider === 'codex'
          ? codexLaunch(execution, inherited, tools)
          : claudeLaunch(execution, inherited));
      } catch (error) {
        if (error instanceof GeneralAgentTaskError) throw error;
        if (object(error)?.code === 'SCOPE_DENIED')
          throw new GeneralAgentTaskError(
            'SCOPE_DENIED',
            '无法使用当前模型服务的授权配置，请检查提供方登录或认证后重试。'
          );
        throw configError(execution.provider);
      }
      signal.throwIfAborted();
      cwd = await mkdtemp(join(tmpdir(), 'ply-general-agent-'));
      const output = responseStream(execution.provider, (text) => {
        if (!signal.aborted) input.onResponse?.(text);
      });
      let outputError: unknown;
      const exec = createBoundExec({ file, cwd, env: launch.env });
      try {
        await exec.execStreaming(
          launch.args,
          (chunk) => {
            if (signal.aborted || outputError) return false;
            try {
              output.push(chunk);
            } catch (error) {
              outputError = error;
              return false;
            }
          },
          { stdin: prompt, signal, maxBuffer: MAX_OUTPUT }
        );
      } catch (error) {
        // A provider may send its only auth diagnostic as a JSON event before a nonzero exit.
        if (error instanceof ExecError && !signal.aborted) throw output.failure(error.stderr);
        throw error;
      }
      signal.throwIfAborted();
      if (outputError) throw outputError;
      return output.finish();
    } catch (error) {
      if (input.signal?.aborted) throw input.signal.reason;
      if (deadline.aborted)
        throw new GeneralAgentTaskError('AGENT_TASK_FAILED', 'Agent 任务超时，请重试。');
      if (error instanceof GeneralAgentTaskError) throw error;
      if (error instanceof ExecError) throw providerError(error.stderr);
      throw providerError();
    } finally {
      if (cwd) await rm(cwd, { force: true, recursive: true });
    }
  };
}
