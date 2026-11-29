import { describe, expect, it } from 'vitest';
import {
  mcpServerFieldCount,
  mcpServerToRegistration,
  registrationToMcpServer,
} from './registration';

describe('MCP registration conversion', () => {
  it('preserves enabled state across canonical conversion', () => {
    const server = registrationToMcpServer(
      {
        name: 'inherited',
        enabled: false,
        cwd: './mcp',
        timeout: 10_000,
        oauth: false,
      },
      ['codex']
    );

    expect(server).toEqual({
      name: 'inherited',
      transport: 'stdio',
      enabled: false,
      cwd: './mcp',
      timeout: 10_000,
      oauth: false,
      providers: ['codex'],
    });

    expect(mcpServerToRegistration(server)).toEqual({
      name: 'inherited',
      transport: 'stdio',
      enabled: false,
      cwd: './mcp',
      timeout: 10_000,
      oauth: false,
    });
  });

  it('does not treat enabled=true as extra merge signal', () => {
    const implicitDefault = registrationToMcpServer({ name: 'docs', url: 'https://example.com' }, [
      'claude',
    ]);
    const explicitDefault = registrationToMcpServer(
      { name: 'docs', url: 'https://example.com', enabled: true },
      ['codex']
    );
    const disabled = registrationToMcpServer(
      { name: 'docs', url: 'https://example.com', enabled: false },
      ['codex']
    );

    expect(mcpServerFieldCount(explicitDefault)).toBe(mcpServerFieldCount(implicitDefault));
    expect(mcpServerFieldCount(disabled)).toBeGreaterThan(mcpServerFieldCount(implicitDefault));
  });
});
