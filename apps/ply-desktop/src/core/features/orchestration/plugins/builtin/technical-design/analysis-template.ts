import { sectionsIn } from '../_shared/markdown-sections';

export function technicalMarkdownStructureIssue(markdown: string): string | undefined {
  const { fence, comment, hasTitle, hasBody } = sectionsIn(markdown, '<技术方案标题>');
  if (fence) return '请先关闭技术文档中的代码块。';
  if (comment) return '请先关闭技术文档中的注释。';
  if (!hasTitle) return '技术文档缺少一级标题。';
  if (!hasBody) return '技术文档缺少正文。';
}
