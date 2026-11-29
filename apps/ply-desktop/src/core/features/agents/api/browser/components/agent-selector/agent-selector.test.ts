import { describe, expect, it } from 'vitest';
import type { AgentCapabilities } from '@core/primitives/agents/api';
import { getHostDependencyErrorMessage } from '@core/primitives/host-dependencies/browser/error-message';
import { getAgentInstallActionState } from './agent-install';
import { buildAgentOptions } from './agent-selector-options';

const capabilities: AgentCapabilities = {
  acp: { kind: 'supported' },
  auth: { kind: 'none' },
  hostDependency: { updates: { kind: 'none' } },
  models: { kind: 'none' },
  effort: { kind: 'none' },
  prompt: { kind: 'none' },
  sessions: { kind: 'none' },
  autoApprove: { kind: 'none' },
  hooks: { kind: 'none' },
  mcp: { kind: 'none' },
  plugins: { kind: 'none' },
  trust: { kind: 'none' },
};

const agents = [
  { id: 'codex', name: 'Codex', capabilities },
  { id: 'claude', name: 'Claude Code', capabilities },
];

describe('buildAgentOptions', () => {
  it('preserves option order regardless of install status and excludes removed agents', () => {
    const options = buildAgentOptions(
      [...agents, { id: 'qwen', name: 'Qwen Code', capabilities }],
      [
        { id: 'claude', status: 'available' },
        { id: 'codex', status: 'missing' },
        { id: 'qwen', status: 'available' },
      ],
      null
    );

    expect(options).toEqual([
      { agentId: 'codex', label: 'Codex', disabledReason: '未安装' },
      { agentId: 'claude', label: 'Claude Code', disabledReason: undefined },
    ]);
  });

  it('keeps the selected option enabled until its install status arrives', () => {
    expect(
      buildAgentOptions(agents, undefined, 'codex').map((option) => option.disabledReason)
    ).toEqual([undefined, '正在检查安装状态…']);
    expect(
      buildAgentOptions(agents, [{ id: 'codex', status: 'missing' }], 'codex')[0]?.disabledReason
    ).toBe('未安装');
  });

  it('keeps an installed option disabled when the caller supplies an eligibility reason', () => {
    expect(
      buildAgentOptions(
        agents,
        [{ id: 'codex', status: 'available' }],
        null,
        () => 'Not available here'
      )[0]?.disabledReason
    ).toBe('Not available here');
  });
});

describe('agent installation', () => {
  it('maps permission install errors to friendly copy', () => {
    expect(
      getHostDependencyErrorMessage({
        type: 'permission-denied',
        id: 'codex',
        message: 'User does not have sufficient permissions.',
        output: 'permission denied',
        exitCode: 243,
      })
    ).toBe('User does not have sufficient permissions.');
  });

  it('maps missing installer errors to friendly copy', () => {
    expect(
      getHostDependencyErrorMessage({
        type: 'installer-missing',
        id: 'codex',
        tool: 'npm',
        method: 'npm',
      })
    ).toBe(
      'The installer `npm` is not installed on this machine, so codex cannot be installed. Install `npm` or choose a different install method.'
    );
  });

  it('disables the install action while an installation is running, and hides it once installed', () => {
    expect(
      getAgentInstallActionState({
        agentName: 'Codex',
        canInstall: true,
        isInstalled: false,
        isInstalling: true,
      })
    ).toEqual({
      render: true,
      disabled: true,
      installing: true,
      label: 'Install Codex',
    });

    expect(
      getAgentInstallActionState({
        agentName: 'Codex',
        canInstall: true,
        isInstalled: true,
        isInstalling: false,
      }).render
    ).toBe(false);
  });
});
