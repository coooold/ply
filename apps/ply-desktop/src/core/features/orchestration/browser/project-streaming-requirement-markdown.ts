// The agent streams a replacement document from the top. Keep the unread chapters of
// the last complete draft on screen; only the validated checkpoint is ever saved.
function chapters(markdown: string) {
  const headings: { offset: number; key: string }[] = [];
  let fence: string | undefined;
  let offset = 0;
  for (const line of markdown.split('\n')) {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker.startsWith(fence) && !line.trim().slice(marker.length).trim())
        fence = undefined;
    } else if (!fence && /^#{1,2}\s+\S/.test(line)) {
      headings.push({ offset, key: line.trimEnd() });
    }
    offset += line.length + 1;
  }
  return headings;
}

export function projectStreamingRequirementMarkdown(
  baseMarkdown: string,
  streamedMarkdown: string
) {
  if (!baseMarkdown || !streamedMarkdown) return streamedMarkdown || baseMarkdown;
  if (baseMarkdown.startsWith(streamedMarkdown)) return baseMarkdown;
  const original = chapters(baseMarkdown);
  const incoming = chapters(streamedMarkdown);
  // Match monotonically, so repeated chapter names or an inserted chapter cannot
  // take the cursor backwards. A renamed title still replaces the old title.
  let matched = -1;
  let matchedIncoming = -1;
  for (const [index, heading] of incoming.entries()) {
    let next = original.findIndex((item, i) => i > matched && item.key === heading.key);
    if (
      next === -1 &&
      index === 0 &&
      heading.key.startsWith('# ') &&
      original[0]?.key.startsWith('# ')
    )
      next = 0;
    if (next !== -1) {
      matched = next;
      matchedIncoming = index;
    }
  }
  if (matched === -1) return streamedMarkdown;
  const tail = original[matched + 1]?.offset ?? baseMarkdown.length;
  const last = incoming[matchedIncoming];
  let prefix = streamedMarkdown;
  if (matchedIncoming === incoming.length - 1) {
    const streamedChapter = streamedMarkdown.slice(last.offset);
    const baseChapter = baseMarkdown.slice(original[matched].offset, tail);
    if (baseChapter.startsWith(streamedChapter)) {
      prefix = streamedMarkdown.slice(0, last.offset) + baseChapter;
    }
  }
  return tail < baseMarkdown.length ? prefix.trimEnd() + '\n\n' + baseMarkdown.slice(tail) : prefix;
}
