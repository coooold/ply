// Retain model/gateway credentials that Codex or Claude can use for custom backends.
export const AGENT_ENV_VARS = [
  'AIMLAPI_API_KEY',
  'ALL_PROXY',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL',
  'ANTHROPIC_DEFAULT_OPUS_MODEL',
  'ANTHROPIC_DEFAULT_SONNET_MODEL',
  'ANTHROPIC_MODEL',
  'ANTHROPIC_SMALL_FAST_MODEL',
  'APPDATA',
  'AWS_ACCESS_KEY_ID',
  'AWS_DEFAULT_REGION',
  'AWS_PROFILE',
  'AWS_REGION',
  'AWS_SECRET_ACCESS_KEY',
  'AWS_SESSION_TOKEN',
  'AZURE_OPENAI_API_ENDPOINT',
  'AZURE_OPENAI_API_KEY',
  'AZURE_OPENAI_KEY',
  'BAILIAN_CODING_PLAN_API_KEY',
  'CLAUDE_CODE_DISABLE_BACKGROUND_TASKS',
  'CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS',
  'CLAUDE_CODE_SUBAGENT_MODEL',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CONFIG_DIR',
  'CODEX_HOME',
  'DASHSCOPE_API_KEY',
  'GEMINI_API_KEY',
  'GH_TOKEN',
  'GITHUB_TOKEN',
  'GOOGLE_API_KEY',
  'GOOGLE_APPLICATION_CREDENTIALS',
  'GOOGLE_CLOUD_LOCATION',
  'GOOGLE_CLOUD_PROJECT',
  'GOOGLE_GENAI_API_VERSION',
  'GOOGLE_VERTEX_BASE_URL',
  'GROQ_API_KEY',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'KIMI_API_KEY',
  'META_API_KEY',
  'MISTRAL_API_KEY',
  'MOONSHOT_API_KEY',
  'NO_PROXY',
  'OPENAI_API_KEY',
  'OPENAI_BASE_URL',
  'OPENAI_MODEL',
  'OPENAI_ORGANIZATION',
  'OPENAI_PROJECT',
  'OPENROUTER_API_KEY',
  'OPENROUTER_BASE_URL',
  'ORCAROUTER_API_KEY',
  'XAI_API_KEY',
  'XDG_CACHE_HOME',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'XDG_STATE_HOME',
  'ZAI_API_KEY',
] as const;

/**
 * The Windows baseline: system and profile directories, command resolution, and platform facts.
 * Windows stores well-known paths as references such as `%SystemDrive%\ProgramData` and expands
 * them against the agent's own environment; a missing variable leaves a relative path that
 * resolves under the agent's cwd. APPDATA is in AGENT_ENV_VARS, and USERNAME repeats USER. Machine
 * and domain identity (COMPUTERNAME, USERDOMAIN, USERDNSDOMAIN, LOGONSERVER) stays out.
 */
const WINDOWS_AGENT_ENV_VARS = [
  'SystemDrive',
  'SystemRoot',
  'windir',
  'ProgramData',
  'ALLUSERSPROFILE',
  'PUBLIC',
  'ProgramFiles',
  'ProgramFiles(x86)',
  'ProgramW6432',
  'CommonProgramFiles',
  'CommonProgramFiles(x86)',
  'CommonProgramW6432',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'USERNAME',
  'LOCALAPPDATA',
  'TEMP',
  'TMP',
  'ComSpec',
  'PATHEXT',
  'OS',
  'PROCESSOR_ARCHITECTURE',
  'NUMBER_OF_PROCESSORS',
] as const;

const DISPLAY_ENV_VARS = [
  'DISPLAY',
  'XAUTHORITY',
  'WAYLAND_DISPLAY',
  'XDG_RUNTIME_DIR',
  'XDG_CURRENT_DESKTOP',
  'XDG_SESSION_TYPE',
  'DBUS_SESSION_BUS_ADDRESS',
] as const;

const GLOBAL_AGENT_ENV_VARS = ['EDITOR', 'VISUAL', 'GIT_EDITOR', 'HOSTNAME', 'LANG', 'TZ'] as const;

const CANONICAL_WINDOWS_ENV_NAMES = new Map(
  [
    'TERM',
    'COLORTERM',
    'TERM_PROGRAM',
    'HOME',
    'USER',
    'PATH',
    ...GLOBAL_AGENT_ENV_VARS,
    ...DISPLAY_ENV_VARS,
    ...AGENT_ENV_VARS,
    ...WINDOWS_AGENT_ENV_VARS,
    'TMPDIR',
    'SSH_AUTH_SOCK',
    'SHELL',
  ].map((key) => [key.toLowerCase(), key] as const)
);

export interface BuildAllowlistedAgentEnvOptions {
  homeDir?: string;
  username?: string;
  includeShellVar?: boolean;
  platform?: AgentEnvPlatform;
}

export type AgentEnvPlatform = 'posix' | 'windows';

type EnvRecord = Readonly<Record<string, string | undefined>>;

export function buildAllowlistedAgentEnv(
  sourceEnv: EnvRecord,
  options: BuildAllowlistedAgentEnvOptions = {}
): Record<string, string> {
  const platform = options.platform ?? currentAgentEnvPlatform();
  const getValue = (key: string): string | undefined =>
    platform === 'windows' ? getWindowsEnvValue(sourceEnv, key) : sourceEnv[key];
  const env: Record<string, string> = {
    TERM: 'xterm-256color',
    COLORTERM: 'truecolor',
    TERM_PROGRAM: 'emdash',
    HOME: getValue('HOME') ?? getValue('USERPROFILE') ?? options.homeDir ?? '',
    USER: getValue('USER') ?? getValue('USERNAME') ?? options.username ?? '',
    PATH: getValue('PATH') ?? '',
    ...getAllowlistedEnv(sourceEnv, GLOBAL_AGENT_ENV_VARS, platform),
    ...getAllowlistedEnv(sourceEnv, DISPLAY_ENV_VARS, platform),
    ...getAllowlistedEnv(sourceEnv, AGENT_ENV_VARS, platform),
  };

  if (platform === 'windows') {
    Object.assign(env, getAllowlistedEnv(sourceEnv, WINDOWS_AGENT_ENV_VARS, platform));
  }

  const tmpDir = getValue('TMPDIR');
  const sshAuthSock = getValue('SSH_AUTH_SOCK');
  const shell = getValue('SHELL');
  if (tmpDir) env.TMPDIR = tmpDir;
  if (sshAuthSock) env.SSH_AUTH_SOCK = sshAuthSock;
  if (options.includeShellVar && shell) env.SHELL = shell;

  return env;
}

export function currentAgentEnvPlatform(
  platform: NodeJS.Platform = process.platform
): AgentEnvPlatform {
  return platform === 'win32' ? 'windows' : 'posix';
}

/**
 * Resolve a Windows environment key deterministically. An exact canonical spelling wins; otherwise
 * the last defined case-insensitive spelling wins. Plain objects can contain duplicate casings after
 * crossing Wire even though the native Windows environment cannot.
 */
export function getWindowsEnvKey(env: EnvRecord, key: string): string | undefined {
  if (env[key] !== undefined) return key;

  const lowerKey = key.toLowerCase();
  let match: string | undefined;
  for (const [candidate, value] of Object.entries(env)) {
    if (value !== undefined && candidate.toLowerCase() === lowerKey) match = candidate;
  }
  return match;
}

export function getWindowsEnvValue(env: EnvRecord, key: string): string | undefined {
  const envKey = getWindowsEnvKey(env, key);
  return envKey ? env[envKey] : undefined;
}

/**
 * Compose environment layers with Windows' case-insensitive key semantics. Later layers win. Known
 * agent keys use their canonical spelling; unknown provider-specific keys retain their first spelling.
 */
export function mergeWindowsEnvLayers(...layers: readonly EnvRecord[]): Record<string, string> {
  const merged: Record<string, string> = {};
  const keysByLowerCase = new Map<string, string>();

  for (const layer of layers) {
    for (const [key, value] of Object.entries(layer)) {
      if (value === undefined) continue;
      const lowerKey = key.toLowerCase();
      const outputKey =
        CANONICAL_WINDOWS_ENV_NAMES.get(lowerKey) ?? keysByLowerCase.get(lowerKey) ?? key;
      keysByLowerCase.set(lowerKey, outputKey);
      merged[outputKey] = value;
    }
  }

  return merged;
}

export function mergeAgentEnvLayers(
  platform: AgentEnvPlatform,
  ...layers: readonly EnvRecord[]
): Record<string, string> {
  if (platform === 'windows') return mergeWindowsEnvLayers(...layers);
  const merged: Record<string, string> = {};
  for (const layer of layers) {
    for (const [key, value] of Object.entries(layer)) {
      if (value !== undefined) merged[key] = value;
    }
  }
  return merged;
}

function getAllowlistedEnv(
  sourceEnv: EnvRecord,
  keys: readonly string[],
  platform: AgentEnvPlatform
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of keys) {
    const value = platform === 'windows' ? getWindowsEnvValue(sourceEnv, key) : sourceEnv[key];
    if (value) env[key] = value;
  }
  return env;
}
