import { sectionsIn } from '../_shared/markdown-sections';
import { requirementAnalysisSectionTitles } from './manifest';

export function requirementMarkdownStructureIssue(markdown: string): string | undefined {
  const { fence, comment } = sectionsIn(markdown, '<需求标题>');
  if (fence) return '请先关闭需求文档中的代码块。';
  if (comment) return '请先关闭需求文档中的注释。';
}

export function defaultRequirementTemplateIssue(markdown: string): string | undefined {
  const required = requirementAnalysisSectionTitles;
  const { hasTitle, sections, fence } = sectionsIn(markdown, '<需求标题>');
  const found = sections.filter(({ title }) => required.includes(title));
  const missing = required.filter((title) => !found.some((section) => section.title === title));
  if (missing.length) return '需求模板缺少章节：' + missing.join('、') + '。';
  if (found.length !== required.length) return '需求模板含有重复章节。';
  if (required.some((title, index) => title !== found[index].title))
    return '需求模板章节顺序不正确。';
  if (!hasTitle) return '需求模板缺少文档标题。';
  if (fence) return '需求文档有未闭合的代码块。';
  const empty = found.filter(({ hasBody }) => !hasBody);
  if (empty.length)
    return '需求模板章节缺少正文：' + empty.map(({ title }) => title).join('、') + '。';
}
