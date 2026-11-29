import { describe, expect, it } from 'vitest';
import { DEFAULT_AGENT_ID, defaultAgentSettingsContribution } from './settings';

describe('default Agent settings', () => {
  const { schema } = defaultAgentSettingsContribution;

  it.each(['codex', 'claude'])('retains the supported default %s', (id) => {
    expect(schema.parse(id)).toBe(id);
  });

  it('falls back from a removed preference to the built-in default for new sessions', () => {
    expect(schema.parse('opencode')).toBe(DEFAULT_AGENT_ID);
    expect(schema.parse(undefined)).toBe(DEFAULT_AGENT_ID);
  });
});
