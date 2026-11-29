import { parse as parseTOML, stringify as stringifyTOML } from 'smol-toml';
import type { PluginFs } from '#primitives/plugin-fs/api';
import type { McpServerRegistration } from '#services/agent-plugins/api/plugins/capabilities/mcp';

// ── Internal helpers ────────────────────────────────────────────────────────

function getNestedValue(obj: Record<string, unknown>, path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>(
      (cur, key) =>
        cur != null && typeof cur === 'object' ? (cur as Record<string, unknown>)[key] : undefined,
      obj
    );
}

function setNestedValue(obj: Record<string, unknown>, path: string, value: unknown): void {
  const keys = path.split('.');
  const last = keys.pop()!;
  const target = keys.reduce<Record<string, unknown>>((cur, key) => {
    if (cur[key] == null || typeof cur[key] !== 'object') cur[key] = {};
    return cur[key] as Record<string, unknown>;
  }, obj);
  target[last] = value;
}

function deepClone<T>(obj: T): T {
  return structuredClone(obj);
}

// ── McpConfigShape ──────────────────────────────────────────────────────────

type McpConfigShape = {
  /** Primary config path: the only file written to. */
  configPath: string;
  /** Extra paths read for migration only — never written. */
  legacyReadPaths?: string[];
  /** Optional server key used only by legacyReadPaths. */
  legacyServersKey?: string;
  /** Treat legacyServersKey as a literal key instead of a dot-delimited object path. */
  legacyServersKeyIsLiteral?: boolean;
  format: 'json' | 'toml';
  serversKey: string;
  /** Treat serversKey as a literal key instead of a dot-delimited object path. */
  serversKeyIsLiteral?: boolean;
  toNative(
    server: McpServerRegistration,
    current?: Record<string, unknown>
  ): Record<string, unknown>;
  fromNative(name: string, raw: Record<string, unknown>): McpServerRegistration;
};

function parseMcpFile(content: string, format: 'json' | 'toml'): Record<string, unknown> {
  return format === 'json'
    ? (JSON.parse(content) as Record<string, unknown>)
    : (parseTOML(content) as Record<string, unknown>);
}

export function createMcpAdapter(shape: McpConfigShape) {
  const getServers = (
    parsed: Record<string, unknown>,
    serversKey = shape.serversKey,
    serversKeyIsLiteral = shape.serversKeyIsLiteral
  ): unknown => (serversKeyIsLiteral ? parsed[serversKey] : getNestedValue(parsed, serversKey));

  const setServers = (
    parsed: Record<string, unknown>,
    servers: unknown,
    serversKey = shape.serversKey,
    serversKeyIsLiteral = shape.serversKeyIsLiteral
  ): void => {
    if (serversKeyIsLiteral) {
      parsed[serversKey] = servers;
      return;
    }
    setNestedValue(parsed, serversKey, servers);
  };

  const legacyServersKey = shape.legacyServersKey ?? shape.serversKey;
  const legacyServersKeyIsLiteral =
    shape.legacyServersKey === undefined
      ? shape.serversKeyIsLiteral
      : shape.legacyServersKeyIsLiteral;

  async function readFromPath(
    fs: PluginFs,
    filePath: string,
    serversKey = shape.serversKey,
    serversKeyIsLiteral = shape.serversKeyIsLiteral
  ): Promise<Map<string, McpServerRegistration>> {
    const content = await fs.read(filePath);
    if (!content) return new Map();
    try {
      const parsed = parseMcpFile(content, shape.format);
      const servers = getServers(parsed, serversKey, serversKeyIsLiteral) ?? {};
      return new Map(
        Object.entries(servers as Record<string, unknown>).map(([name, raw]) => [
          name,
          shape.fromNative(name, raw as Record<string, unknown>),
        ])
      );
    } catch {
      return new Map();
    }
  }

  async function removeFromPath(
    fs: PluginFs,
    filePath: string,
    name: string,
    serversKey = shape.serversKey,
    serversKeyIsLiteral = shape.serversKeyIsLiteral
  ): Promise<void> {
    const content = await fs.read(filePath);
    if (!content) return;
    try {
      const parsed = parseMcpFile(content, shape.format);
      const servers = getServers(parsed, serversKey, serversKeyIsLiteral) ?? {};
      if (!(name in (servers as Record<string, unknown>))) return;
      const filtered = Object.fromEntries(
        Object.entries(servers as Record<string, unknown>).filter(([k]) => k !== name)
      );
      setServers(parsed, filtered, serversKey, serversKeyIsLiteral);
      const output =
        shape.format === 'json' ? JSON.stringify(parsed, null, 2) + '\n' : stringifyTOML(parsed);
      await fs.write(filePath, output);
    } catch {
      // ignore parse errors in legacy files
    }
  }

  return {
    async readServers(fs: PluginFs): Promise<McpServerRegistration[]> {
      const serverMap = new Map<string, McpServerRegistration>();
      // Legacy paths first (lower priority — canonical wins on name conflict)
      for (const legacyPath of shape.legacyReadPaths ?? []) {
        for (const [name, reg] of await readFromPath(
          fs,
          legacyPath,
          legacyServersKey,
          legacyServersKeyIsLiteral
        )) {
          if (!serverMap.has(name)) serverMap.set(name, reg);
        }
      }
      // Canonical path — overwrites any legacy entry with the same name
      for (const [name, reg] of await readFromPath(fs, shape.configPath)) {
        serverMap.set(name, reg);
      }
      return Array.from(serverMap.values());
    },
    async writeServers(fs: PluginFs, servers: McpServerRegistration[]): Promise<void> {
      // Always write the canonical path only; legacy paths are read-only
      const content = await fs.read(shape.configPath);
      const parsed: Record<string, unknown> = content ? parseMcpFile(content, shape.format) : {};
      const currentServers = getServers(parsed);
      const currentEntries =
        currentServers && typeof currentServers === 'object'
          ? (currentServers as Record<string, unknown>)
          : {};
      const native = Object.fromEntries(
        servers.map((server) => {
          const current = currentEntries[server.name];
          return [
            server.name,
            shape.toNative(
              server,
              current && typeof current === 'object'
                ? (current as Record<string, unknown>)
                : undefined
            ),
          ];
        })
      );
      setServers(parsed, native);
      const output =
        shape.format === 'json' ? JSON.stringify(parsed, null, 2) + '\n' : stringifyTOML(parsed);
      await fs.write(shape.configPath, output);
    },
    async removeServer(fs: PluginFs, name: string): Promise<void> {
      // Remove from canonical path
      await removeFromPath(fs, shape.configPath, name);
      // Remove from all legacy paths so a stale copy cannot resurface on next read
      for (const legacyPath of shape.legacyReadPaths ?? []) {
        await removeFromPath(fs, legacyPath, name, legacyServersKey, legacyServersKeyIsLiteral);
      }
    },
  };
}

// ── Per-provider adapters ───────────────────────────────────────────────────

/** Passthrough adapter — agent uses canonical format (mcpServers JSON key). */
export function passthroughMcpAdapter(configPath: string, legacyReadPaths?: string[]) {
  return createMcpAdapter({
    configPath,
    legacyReadPaths,
    format: 'json',
    serversKey: 'mcpServers',
    toNative(s) {
      const { name: _n, ...rest } = s;
      return rest as Record<string, unknown>;
    },
    fromNative(name, raw) {
      return { name, ...raw } as McpServerRegistration;
    },
  });
}

/**
 * Codex adapter — TOML file with stdio and streamable HTTP servers.
 * Config: ~/.codex/config.toml, key: mcp_servers.
 */
export function codexMcpAdapter(configPath = '.codex/config.toml') {
  return createMcpAdapter({
    configPath,
    format: 'toml',
    serversKey: 'mcp_servers',
    toNative(s) {
      const entry = deepClone(s) as Record<string, unknown>;
      const isHttp =
        entry.transport === 'http' ||
        entry.type === 'http' ||
        (typeof entry.url === 'string' && typeof entry.command !== 'string');

      delete entry.name;
      delete entry.transport;
      delete entry.type;

      if (isHttp && entry.headers && !entry.http_headers) {
        entry.http_headers = entry.headers;
        delete entry.headers;
      }

      return entry;
    },
    fromNative(name, raw) {
      const entry = deepClone(raw) as Record<string, unknown>;
      const isHttp = typeof entry.url === 'string' && typeof entry.command !== 'string';

      if (isHttp) {
        if (entry.http_headers && !entry.headers) {
          entry.headers = entry.http_headers;
        }
        delete entry.http_headers;
        entry.transport = 'http';
        entry.type = 'http';
      }

      return { name, ...entry } as McpServerRegistration;
    },
  });
}
