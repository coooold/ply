import { requirementAnalysisSectionTitles } from './manifest';

function containsBodyText(line: string) {
  const text = line.replace(/^(?:\s*>\s*)+/u, '').replace(/^\s*(?:\d+[.)]|[-+*])\s+/u, '');
  return (
    !/^ {0,3}(?:#{1,6}(?:\s|$)|\[[^\]]+\]:\s)/u.test(text) &&
    /[\p{L}\p{N}]/u.test(text.replace(/<\/?[a-z][\w-]*(?:\s[^<>]*|\s*\/?)>/giu, ''))
  );
}

function sectionsIn(markdown: string) {
  let fence: string | undefined;
  let comment = false;
  let hasTitle = false;
  const sections: { title: string; hasBody: boolean }[] = [];
  let current: (typeof sections)[number] | undefined;
  for (let line of markdown.split(/\r?\n/u)) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/u.exec(line);
    const canStartHeading = !comment && /^ {0,3}#/u.test(line);
    if (fence) {
      if (
        marker &&
        marker[1][0] === fence[0] &&
        marker[1].length >= fence.length &&
        !marker[2].trim()
      ) {
        fence = undefined;
      } else if (current && line.trim()) {
        current.hasBody = true;
      }
      continue;
    }
    if (comment) {
      const end = line.indexOf('-->');
      if (end < 0) continue;
      comment = false;
      // Text after the closing marker may be visible, but is not a block heading.
      line = line.slice(end + 3);
    } else if (marker) {
      fence = marker[1];
      continue;
    }
    line = line.replace(/<!--.*?-->/gu, '');
    const commentStart = line.indexOf('<!--');
    if (commentStart >= 0) {
      comment = true;
      line = line.slice(0, commentStart);
    }
    const heading = canStartHeading && /^ {0,3}(#{1,6})(?:[ \t]+(.*)|$)/u.exec(line);
    if (heading) {
      const title = (heading[2] ?? '').replace(/[ \t]+#+$/u, '').trim();
      if (heading[1] === '#') {
        if (title && title !== '<需求标题>' && !sections.length) hasTitle = true;
        current = undefined;
      } else if (heading[1] === '##') {
        current = { title: title.replace(/^\d+[.．、)][ \t]*/u, ''), hasBody: false };
        sections.push(current);
      }
      continue;
    }
    // A heading, comment, horizontal separator or empty table row is not section prose.
    if (current && containsBodyText(line)) current.hasBody = true;
  }
  return { hasTitle, sections, fence, comment };
}

export function requirementMarkdownStructureIssue(markdown: string): string | undefined {
  const { fence, comment } = sectionsIn(markdown);
  if (fence) return '请先关闭需求文档中的代码块。';
  if (comment) return '请先关闭需求文档中的注释。';
}

export function defaultRequirementTemplateIssue(markdown: string): string | undefined {
  const required = requirementAnalysisSectionTitles;
  const { hasTitle, sections, fence } = sectionsIn(markdown);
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
