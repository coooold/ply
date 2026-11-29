import { describe, expect, it } from 'vitest';
import {
  chooseRequirementBranch,
  parseWorkbenchPreparation,
  requirementBranchPrefix,
  requirementDatePrefix,
} from './requirement-naming';

const answer = {
  title: ' 修复搜索排序 ',
  goal: '确保搜索排序正确',
  category: 'bug',
  branchSlug: 'search-order',
};
const response = JSON.stringify(answer);
const datePrefix = requirementDatePrefix(new Date(2026, 8, 7, 23, 59));
const baseBranch = '260907-fix-search-order';

describe('需求命名', () => {
  it('使用本地历日 YYMMDD，补齐月份和日期', () => {
    expect(datePrefix).toBe('260907');
    expect(requirementDatePrefix(new Date(2027, 0, 1))).toBe('270101');
  });

  it.each([
    ['idea', 'feat'],
    ['document', 'spec'],
    ['bug', 'fix'],
    ['task', 'task'],
  ] as const)('类别 %j 产生 %s 前缀的分支', (category, prefix) => {
    expect(requirementBranchPrefix(category)).toBe(prefix);
  });

  it('容许单个 JSON 围栏，但拒绝路径、非法词干、多行标题及额外字段', () => {
    expect(parseWorkbenchPreparation('```json\n' + response + '\n```')).toEqual(
      parseWorkbenchPreparation(response)
    );
    for (const branchSlug of [
      '../evil',
      'feature/path',
      'UPPERCASE',
      'a--b',
      'name.lock',
      '-flag',
    ]) {
      expect(() => parseWorkbenchPreparation(JSON.stringify({ ...answer, branchSlug }))).toThrow(
        '未返回有效'
      );
    }
    expect(() =>
      parseWorkbenchPreparation(JSON.stringify({ ...answer, title: '多行\n标题' }))
    ).toThrow('未返回有效');
    expect(() => parseWorkbenchPreparation(JSON.stringify({ ...answer, command: 'x' }))).toThrow(
      '未返回有效'
    );
  });
});

describe('需求分支去重', () => {
  it('没有冲突时保留原名，即使相似分支已经存在', () => {
    expect(
      chooseRequirementBranch(baseBranch, new Set([`${baseBranch}-1234`, `${baseBranch}-redo/fix`]))
    ).toBe(baseBranch);
  });

  it.each([baseBranch, baseBranch.toUpperCase(), `${baseBranch}/child`])(
    '存在冲突分支 %s 时只追加四位数字',
    (occupied) => {
      expect(chooseRequirementBranch(baseBranch, [occupied])).toMatch(
        /^260907-fix-search-order-[1-9]\d{3}$/
      );
    }
  );

  it('跳过被占用的尾号以及它们的子分支，并在全部占用时报告失败', () => {
    const roots = Array.from({ length: 9000 }, (_, i) => `${baseBranch}-${i + 1000}`);
    const lastFree = roots.pop();
    if (!lastFree) throw new Error('缺少测试尾号');
    const occupied = [`${baseBranch.toUpperCase()}/child`, ...roots.map((root) => `${root}/child`)];
    expect(chooseRequirementBranch(baseBranch, occupied)).toBe(lastFree);
    expect(() =>
      chooseRequirementBranch(baseBranch, [...occupied, lastFree.toUpperCase()])
    ).toThrow('可用分支名称已用尽');
  });
});
