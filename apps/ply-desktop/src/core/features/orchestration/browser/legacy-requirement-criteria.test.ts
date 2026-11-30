import { expect, it } from 'vitest';
import { legacyRequirementCriteria } from './legacy-requirement-criteria';

it('extracts only outcomes explicitly described in a legacy document', () => {
  expect(
    legacyRequirementCriteria(
      [
        '# 取消订单',
        '',
        '原始背景不能视为结果。',
        '',
        '## 1. 可验证结果',
        '',
        '- 状态显示为 **已取消**。',
        '- 同一订单不能重复取消。',
        '',
        '## 2. 参考资料',
        '',
        '不属于结果。',
      ].join('\n')
    )
  ).toEqual(['状态显示为 已取消。', '同一订单不能重复取消。']);
});

it('does not interpret a sample heading in a fenced block as an outcome', () => {
  expect(
    legacyRequirementCriteria(['```markdown', '## 可验证结果', '- 示例', '```'].join('\n'))
  ).toEqual([]);
});
