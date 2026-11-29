import { describe, expect, it } from 'vitest';
import { projectStreamingRequirementMarkdown as project } from './project-streaming-requirement-markdown';

const original = '# 需求\n\n## 目标\n\n旧目标\n\n## 范围\n\n旧范围\n\n## 风险\n\n待评估';
describe('需求流式工作稿', () => {
  it('第一轮无原稿直接展示，后续不因短前缀清空原稿', () => {
    expect(project('', '# 草稿')).toBe('# 草稿');
    expect(project(original, '# 需求\n\n## 目标\n')).toBe(original);
    expect(project(original, '')).toBe(original);
  });
  it('只替换已到达的章节，进入下一节不隐藏其原内容', () => {
    const revision = '# 需求\n\n## 目标\n\n新目标\n\n';
    expect(project(original, revision)).toBe(original.replace('旧目标', '新目标'));
    expect(project(original, revision + '## 范围\n')).toBe(original.replace('旧目标', '新目标'));
  });
  it('支持新增章节，不把代码围栏里面的标题误认为实际章节', () => {
    const added = '# 新需求\n\n## 新增\n\n~~~md\n## 风险\n~~~\n';
    expect(project(original, added)).toBe(
      added.trimEnd() + '\n\n' + original.slice(original.indexOf('## 目标'))
    );
  });
});
