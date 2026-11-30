import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  BUNDLED_SKILL_CONTEXT_MARKER,
  formatSkillHubContext,
  MAX_SKILL_HUB_CONTEXT_LENGTH,
} from '../dist/index.mjs';

const skill = {
  id: 'example',
  displayName: '示例',
  description: '测试夹具',
  content: '示例正文。',
};

test('only current SkillHub references are formatted for supported providers', () => {
  const context = formatSkillHubContext('codex', [skill]);
  assert.equal(context, formatSkillHubContext('claude', [skill]));
  assert.ok(context.startsWith(BUNDLED_SKILL_CONTEXT_MARKER));
  assert.ok(context.includes('## 示例 (example)\n\n示例正文。'));
  assert.equal(formatSkillHubContext('codex', []), undefined);
  assert.equal(formatSkillHubContext('other', [skill]), undefined);
  assert.equal(
    formatSkillHubContext('claude', [
      { ...skill, content: 'a'.repeat(MAX_SKILL_HUB_CONTEXT_LENGTH) },
    ]),
    undefined
  );
  assert.equal(
    formatSkillHubContext('codex', [
      { ...skill, content: '字'.repeat(MAX_SKILL_HUB_CONTEXT_LENGTH / 3) },
    ]),
    undefined
  );
});
