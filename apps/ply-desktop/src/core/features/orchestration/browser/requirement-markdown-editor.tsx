import { fieldFocusHighlight } from '@ply/ui/styles/recipes/input';
import { Extension, type Editor, type JSONContent } from '@tiptap/core';
import { TableKit } from '@tiptap/extension-table';
import { Markdown } from '@tiptap/markdown';
import type { Node as EditorNode } from '@tiptap/pm/model';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { EditorContent, useEditor } from '@tiptap/react';
import { StarterKit } from '@tiptap/starter-kit';
import { useLayoutEffect, useRef } from 'react';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { useMarkdownLinkOpener } from '@core/primitives/external-links/browser';
import './requirement-markdown-editor.css';

const markdownParser = unified().use(remarkParse).use(remarkGfm);
const externalUpdate = 'ply.requirement-markdown.external-update';
const flashKey = new PluginKey<DecorationSet>('ply.requirement-markdown.agent-update');
const flashDuration = 1800;

type SourceRange = { from: number; to: number };
type SourceBlock = SourceRange & { node: EditorNode };
type Source = { markdown: string; blocks: SourceBlock[]; definitions: SourceRange[] };
type MarkdownInput = ReturnType<typeof parseMarkdownInput>;

const RequirementEditorSync = Extension.create({
  name: 'requirementEditorSync',
  addProseMirrorPlugins() {
    const editor = this.editor;
    return [
      new Plugin({
        key: flashKey,
        // The contenteditable attribute prevents ordinary edits; this additionally rejects late
        // composition, paste, undo or other user transactions while the Agent owns the draft.
        filterTransaction(transaction) {
          return (
            !transaction.docChanged ||
            editor.isEditable ||
            transaction.getMeta(externalUpdate) === true
          );
        },
        state: {
          init: () => DecorationSet.empty,
          apply(transaction, decorations) {
            const next: DecorationSet | undefined = transaction.getMeta(flashKey);
            return next ?? decorations.map(transaction.mapping, transaction.doc);
          },
        },
        props: { decorations: (state) => flashKey.getState(state) },
      }),
    ];
  },
});

const extensions = [
  StarterKit.configure({
    trailingNode: false,
    link: {
      openOnClick: false,
      linkOnPaste: false,
      isAllowedUri: (href) => /^https?:\/\//i.test(href),
    },
  }),
  TableKit.configure({ table: { resizable: false } }),
  Markdown.configure({ markedOptions: { gfm: true } }),
  RequirementEditorSync,
];

// The Markdown extension can interpret raw HTML via DOMParser. Convert HTML and images to
// inert text before they reach it (including nested list/table/quote content). Markdown source
// for unchanged blocks is kept separately and is never directly mounted as DOM.
function parseMarkdownInput(markdown: string) {
  const tree = markdownParser.parse(markdown);
  const replacements = new Map<number, string>();
  const literal: { from: number; to: number }[] = [];
  function collect(node: {
    type: string;
    position?: {
      start: { offset?: number };
      end: { offset?: number };
    };
    children?: unknown[];
  }) {
    const from = node.position?.start.offset;
    const to = node.position?.end.offset;
    if (from != null && to != null) {
      if (node.type === 'inlineCode' || node.type === 'code') literal.push({ from, to });
      if (node.type === 'image' || node.type === 'imageReference') replacements.set(from, '\\!');
    }
    for (const child of node.children ?? []) {
      if (child && typeof child === 'object' && 'type' in child && typeof child.type === 'string')
        collect(child as Parameters<typeof collect>[0]);
    }
  }
  collect(tree);
  let range = 0;
  for (const match of markdown.matchAll(/</gu)) {
    const from = match.index;
    while (literal[range] && literal[range].to <= from) range++;
    const code = literal[range];
    if (code && code.from <= from) continue;
    // Preserve ordinary web autolinks, but never hand anything else that could be an HTML
    // opening marker to the Markdown library (even if its lexer disagrees with remark).
    if (/^<https?:\/\/[^<>\t\r\n ]+>/iu.test(markdown.slice(from))) continue;
    replacements.set(from, '&lt;');
  }
  let cursor = 0;
  const safe =
    [...replacements.entries()]
      .sort(([a], [b]) => a - b)
      .map(([from, replacement]) => {
        const value = markdown.slice(cursor, from) + replacement;
        cursor = from + 1;
        return value;
      })
      .join('') + markdown.slice(cursor);

  return {
    sourceBlocks: tree.children.filter(({ type }) => type !== 'definition'),
    definitions: tree.children.flatMap(({ type, position }) => {
      const from = position?.start.offset;
      const to = position?.end.offset;
      return type === 'definition' && from != null && to != null ? [{ from, to }] : [];
    }),
    safe,
  };
}

function editorDocument(editor: Editor, input: MarkdownInput) {
  const doc = editor.markdown?.parse(input.safe);
  if (!doc) return null;
  // The parser sometimes materializes consecutive source blank lines as empty blocks. Visual
  // spacing belongs to the editor style; actual source spacing remains in the tracked Markdown.
  const content = doc.content?.filter(
    ({ type, content }: JSONContent) => type !== 'paragraph' || Boolean(content?.length)
  );
  if (!content?.length) return editor.schema.topNodeType.createAndFill();
  return editor.schema.nodeFromJSON({ ...doc, content });
}

function trackSource(editor: Editor, markdown: string, input: MarkdownInput): Source {
  const blocks: SourceBlock[] = [];
  const { doc } = editor.state;
  if (input.sourceBlocks.length === doc.childCount) {
    doc.forEach((node, _, index) => {
      const range = input.sourceBlocks[index].position;
      const from = range?.start.offset;
      const to = range?.end.offset;
      if (from != null && to != null) blocks.push({ node, from, to });
    });
  }
  return { markdown, blocks, definitions: input.definitions };
}

function serializeEditedMarkdown(editor: Editor, original: Source | undefined) {
  const manager = editor.markdown;
  if (!manager || !original?.blocks.length) return editor.getMarkdown();

  // ProseMirror retains references of unmodified siblings, so ordinary edits only normalize
  // the edited block, and do not rewrite the whole document (table spacing, fence style, etc.).
  const nodes = new Map(original.blocks.map((block, index) => [block.node, { ...block, index }]));
  const reused: SourceRange[] = [];
  const raw = (from: number, to: number) => {
    if (from < to) reused.push({ from, to });
    return original.markdown.slice(from, to);
  };
  let output = raw(0, original.blocks[0].from);
  let previous: (SourceBlock & { index: number }) | undefined;
  editor.state.doc.forEach((node, _, index) => {
    const block = nodes.get(node);
    if (index > 0)
      output +=
        previous &&
        block &&
        // A deleted node must not reappear through the gap between its surviving neighbors.
        block.index === previous.index + 1
          ? raw(previous.to, block.from)
          : '\n\n';
    output += block
      ? raw(block.from, block.to)
      : manager.serialize({ type: 'doc', content: [node.toJSON()] });
    previous = block;
  });
  const trailing = raw(original.blocks[original.blocks.length - 1].to, original.markdown.length);
  // Definitions aren't editable blocks. A change to a neighboring heading can make us replace
  // its source gap, but surviving [label][id] syntax still relies on the original definitions.
  // Keep any lost declarations at the end rather than rewriting all reference-style links.
  if (original.definitions.length > 0) {
    reused.sort((a, b) => a.from - b.from);
    let cursor = 0;
    for (const definition of original.definitions) {
      while (reused[cursor] && reused[cursor].to <= definition.from) cursor++;
      const interval = reused[cursor];
      if (!interval || interval.from > definition.from || interval.to < definition.to)
        output += '\n\n' + original.markdown.slice(definition.from, definition.to);
    }
  }
  output += trailing;
  return output;
}

function sameNode(a: EditorNode | undefined, b: EditorNode | undefined) {
  return !!a && !!b && a.eq(b);
}

type AgentRunFlash = {
  id: string;
  baseline: EditorNode;
  shown: Map<number, { expires: number; nodeType: string; animationDelay: number }>;
  settled: boolean;
};

function changedBlockFlashes(run: AgentRunFlash, after: EditorNode) {
  const unchanged = new Map<string, number>();
  run.baseline.forEach((node) => {
    const key = JSON.stringify(node.toJSON());
    unchanged.set(key, (unchanged.get(key) ?? 0) + 1);
  });
  const now = Date.now();
  const changes: Decoration[] = [];
  after.forEach((node, offset, index) => {
    const key = JSON.stringify(node.toJSON());
    const count = unchanged.get(key) ?? 0;
    if (count > 0) {
      unchanged.set(key, count - 1);
      return;
    }
    // A partial paragraph can grow on every frame. Its slot has one flash per run.
    let flash = run.shown.get(index);
    if (!flash) {
      flash = { expires: now + flashDuration, nodeType: node.type.name, animationDelay: 0 };
      run.shown.set(index, flash);
    }
    if (flash.expires <= now) return;
    // If a partial paragraph becomes a heading or table, the DOM node is replaced. Start
    // that element's animation at the elapsed phase, not at the beginning again.
    if (flash.nodeType !== node.type.name) {
      flash.nodeType = node.type.name;
      flash.animationDelay = flash.expires - now - flashDuration;
    }
    const style = flash.animationDelay
      ? { style: '--requirement-agent-edit-delay: ' + flash.animationDelay + 'ms' }
      : {};
    changes.push(
      Decoration.node(
        offset,
        offset + node.nodeSize,
        { 'data-agent-updated': 'true', ...style },
        { expires: flash.expires }
      )
    );
  });
  return DecorationSet.create(after, changes);
}

function flashExpiration(decoration: Decoration): number {
  const expires: unknown = decoration.spec.expires;
  return typeof expires === 'number' ? expires : Infinity;
}

function scheduleFlashExpiry(
  editor: Editor,
  timer: { current: ReturnType<typeof setTimeout> | undefined }
) {
  clearTimeout(timer.current);
  const flashes = flashKey.getState(editor.state)?.find() ?? [];
  const expiry = flashes.reduce(
    (first, decor) => Math.min(first, flashExpiration(decor)),
    Infinity
  );
  if (!Number.isFinite(expiry)) return;
  timer.current = setTimeout(
    () => {
      if (editor.isDestroyed) return;
      const now = Date.now();
      const current = flashKey.getState(editor.state);
      if (current) {
        const ended = current.find().filter((decoration) => flashExpiration(decoration) <= now);
        if (ended.length > 0)
          editor.view.dispatch(editor.state.tr.setMeta(flashKey, current.remove(ended)));
      }
      scheduleFlashExpiry(editor, timer);
    },
    Math.max(1, expiry - Date.now())
  );
}

function replaceExternalContent(editor: Editor, next: EditorNode, flashes: DecorationSet) {
  const { doc } = editor.state;
  let prefix = 0;
  let suffix = 0;
  let from = 0;
  let unchangedEnd = 0;
  while (
    prefix < Math.min(doc.childCount, next.childCount) &&
    sameNode(doc.child(prefix), next.child(prefix))
  ) {
    from += doc.child(prefix++).nodeSize;
  }
  while (suffix + prefix < Math.min(doc.childCount, next.childCount)) {
    const old = doc.child(doc.childCount - suffix - 1);
    if (!sameNode(old, next.child(next.childCount - suffix - 1))) break;
    unchangedEnd += old.nodeSize;
    suffix++;
  }
  const transaction = editor.state.tr;
  if (prefix !== doc.childCount || prefix !== next.childCount) {
    transaction.replaceWith(
      from,
      doc.content.size - unchangedEnd,
      next.content.cut(from, next.content.size - unchangedEnd)
    );
  }
  editor.view.dispatch(
    transaction
      .setMeta('addToHistory', false)
      .setMeta('preventUpdate', true)
      .setMeta(externalUpdate, true)
      .setMeta(flashKey, flashes)
  );
}

export function RequirementMarkdownEditor({
  markdown,
  documentLabel = '需求文档',
  onChange,
  readOnly,
  agentUpdate,
}: {
  markdown: string;
  documentLabel?: string;
  onChange?: (markdown: string) => void;
  readOnly: boolean;
  /** Stable identifier for the current stream/final Agent edit, not a token counter. */
  agentUpdate?: string;
}) {
  const original = useRef<Source | undefined>(undefined);
  const displayed = useRef<string | undefined>(undefined);
  const run = useRef<AgentRunFlash | undefined>(undefined);
  const flashTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const openLink = useMarkdownLinkOpener();
  const editor = useEditor({
    extensions,
    editable: !readOnly,
    immediatelyRender: true,
    shouldRerenderOnTransaction: false,
    editorProps: {
      attributes: {
        class: `requirement-markdown-content rounded-md p-3 ${fieldFocusHighlight}`,
        tabindex: '0',
        role: 'textbox',
        'aria-label': 'Markdown 正文',
        'aria-multiline': 'true',
        'aria-readonly': String(readOnly),
        'data-placeholder': `编写${documentLabel}…`,
      },
      // ProseMirror parses clipboard/drop input before calling handlePaste/handleDrop. Strip
      // the HTML before that step, so untrusted subresource tags are never constructed.
      transformPastedHTML: () => '',
      handlePaste(view, event) {
        // Insert only plain text; ordinary keyboard-input rules still apply.
        if (view.editable) {
          const text = event.clipboardData?.getData('text/plain');
          if (text) view.dispatch(view.state.tr.insertText(text).scrollIntoView());
        }
        return true;
      },
      handleDrop: () => true,
      handleClick(view, _pos, event) {
        if (!(event.target instanceof Element)) return false;
        const link = event.target.closest<HTMLAnchorElement>('a[href]');
        if (!link) return false;
        if (!view.editable || event.metaKey || event.ctrlKey)
          openLink(link.getAttribute('href') ?? '');
        return true;
      },
    },
    onUpdate({ editor }) {
      if (!editor.isEditable) return;
      const output = serializeEditedMarkdown(editor, original.current);
      if (output !== displayed.current) {
        displayed.current = output;
        onChange?.(output);
      }
    },
  });

  useLayoutEffect(() => {
    if (!editor) return;
    editor.setEditable(!readOnly, false);
    editor.view.dom.setAttribute('aria-readonly', String(readOnly));
    if (agentUpdate !== run.current?.id) {
      run.current = agentUpdate
        ? { id: agentUpdate, baseline: editor.state.doc, shown: new Map(), settled: false }
        : undefined;
      editor.view.dispatch(editor.state.tr.setMeta(flashKey, DecorationSet.empty));
      scheduleFlashExpiry(editor, flashTimer);
    }
    if (markdown !== displayed.current) {
      const source = parseMarkdownInput(markdown);
      const next = editorDocument(editor, source);
      if (next) {
        const current = run.current;
        if (current && displayed.current === undefined) current.baseline = next;
        const flashes =
          current && !current.settled ? changedBlockFlashes(current, next) : DecorationSet.empty;
        // Preserve the decoration across streamed edits in the same transaction as the text update.
        replaceExternalContent(editor, next, flashes);
        original.current = trackSource(editor, markdown, source);
        displayed.current = markdown;
        scheduleFlashExpiry(editor, flashTimer);
      }
    }
    // Include any blocks that only appeared in the final saved Markdown above; subsequent
    // manual/external edits are not part of this Agent run even if the retained ID stays the same.
    if (run.current && !readOnly) run.current.settled = true;
  }, [editor, markdown, readOnly, agentUpdate]);

  useLayoutEffect(() => () => clearTimeout(flashTimer.current), []);

  return (
    <section aria-label={`${documentLabel}草稿`} className="min-w-0">
      <EditorContent editor={editor} />
    </section>
  );
}
