import { Markdown } from '@ply/ui/react/components';
import { Textarea } from '@ply/ui/react/primitives';
import { fieldFocusHighlight } from '@ply/ui/styles/recipes/input';
import { useDeferredValue, useState } from 'react';
import { useMarkdownLinkOpener } from '@core/primitives/external-links/browser';
import type { Json } from '../api/plugins/protocol';

const blockNonWebLinks = (href: string) => !/^https?:\/\//i.test(href);

export function WorkbenchMarkdown({
  content,
  focusable = false,
}: {
  content: string;
  focusable?: boolean;
}) {
  const onOpenLink = useMarkdownLinkOpener(blockNonWebLinks);
  const markdown = (
    <Markdown
      content={content}
      className="min-w-0 break-words"
      allowHtml={false}
      allowImages={false}
      isolateMermaid
      decorativeBorders={false}
      onOpenLink={onOpenLink}
    />
  );
  return focusable ? (
    <div
      role="region"
      aria-label="Markdown 预览"
      tabIndex={0}
      className={`min-w-0 rounded-md p-3 ${fieldFocusHighlight}`}
    >
      {markdown}
    </div>
  ) : (
    markdown
  );
}

export function workbenchMarkdownBody(value?: Json) {
  return value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    typeof value.markdown === 'string' &&
    value.markdown.trim()
    ? value.markdown
    : undefined;
}

export function useWorkbenchMarkdownDraft(initial?: string) {
  const [markdown, setMarkdown] = useState(initial ?? '');
  const payload: Record<string, Json> = markdown.trim() ? { markdown } : {};
  return {
    markdown,
    setMarkdown,
    payload,
  };
}

export function WorkbenchMarkdownEditor({
  markdown,
  setMarkdown,
  instructions,
  disabled,
}: {
  markdown: string;
  setMarkdown: (markdown: string) => void;
  instructions?: string;
  disabled?: boolean;
}) {
  const preview = useDeferredValue(markdown);
  return (
    <div className="min-w-0 space-y-2">
      {instructions && (
        <div className="text-sm">
          <p className="font-medium">文档编写要求</p>
          <p className="break-words whitespace-pre-wrap text-foreground-muted">{instructions}</p>
        </div>
      )}
      <label className="flex min-w-0 flex-col gap-1 text-sm">
        <span className="text-foreground-muted">Markdown 正文</span>
        <Textarea
          className="w-full border-transparent bg-background-secondary font-mono"
          rows={5}
          disabled={disabled}
          value={markdown}
          onChange={(event) => setMarkdown(event.currentTarget.value)}
        />
      </label>
      <p className="text-xs text-foreground-muted">
        正文供阅读和签收，下方字段供流程使用。支持 Markdown 表格和 Mermaid
        代码块（如流程图、时序图）。
        {instructions !== undefined &&
          '留空时仅根据下方字段生成基础正文，签收前请按编写要求核对补充。'}
      </p>
      {preview.trim() && (
        <section aria-label="Markdown 预览" className="min-w-0 space-y-1">
          <p className="text-xs text-foreground-muted">Markdown 预览</p>
          <WorkbenchMarkdown content={preview} />
        </section>
      )}
    </div>
  );
}
