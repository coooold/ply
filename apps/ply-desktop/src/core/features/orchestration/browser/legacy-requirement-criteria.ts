import remarkParse from 'remark-parse';
import { unified } from 'unified';

const parser = unified().use(remarkParse);
const outcomeHeadings = new Set(['可验证结果', '预期结果', '预期业务结果', '成功条件', '验收标准']);
type TextNode = { type: string; value?: string; children?: readonly TextNode[] };

function plainText(node: TextNode): string {
  if (node.type === 'text' || node.type === 'inlineCode') return node.value ?? '';
  if (node.type === 'break') return ' ';
  return node.children?.map(plainText).join('') ?? '';
}

/** Older drafts without generated criteria can submit outcomes explicitly written in the document. */
export function legacyRequirementCriteria(markdown: string): string[] {
  let headingDepth: number | undefined;
  const outcomes = new Set<string>();
  function add(value: string) {
    const text = value.replace(/\s+/gu, ' ').trim();
    if (text) outcomes.add(text);
  }
  for (const block of parser.parse(markdown).children) {
    if (block.type === 'heading') {
      if (headingDepth !== undefined && block.depth <= headingDepth) headingDepth = undefined;
      const title = plainText(block)
        .trim()
        .replace(/^\d+[.、]\s*/u, '');
      if (outcomeHeadings.has(title)) headingDepth = block.depth;
      continue;
    }
    if (headingDepth === undefined) continue;
    if (block.type === 'paragraph') add(plainText(block));
    if (block.type === 'list') {
      for (const item of block.children) {
        add(
          item.children
            .filter((child) => child.type === 'paragraph')
            .map(plainText)
            .join(' ')
        );
      }
    }
  }
  return [...outcomes];
}
