function containsBodyText(line: string) {
  const text = line.replace(/^(?:\s*>\s*)+/u, '').replace(/^\s*(?:\d+[.)]|[-+*])\s+/u, '');
  return (
    !/^ {0,3}(?:#{1,6}(?:\s|$)|\[[^\]]+\]:\s)/u.test(text) &&
    /[\p{L}\p{N}]/u.test(text.replace(/<\/?[a-z][\w-]*(?:\s[^<>]*|\s*\/?)>/giu, ''))
  );
}

export function sectionsIn(markdown: string, placeholder: string) {
  let fence: string | undefined;
  let comment = false;
  let hasTitle = false;
  let hasBody = false;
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
      } else if (line.trim()) {
        hasBody = true;
        if (current) current.hasBody = true;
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
        if (title && title !== placeholder && !sections.length) hasTitle = true;
        current = undefined;
      } else if (heading[1] === '##') {
        current = { title: title.replace(/^\d+[.．、)][ \t]*/u, ''), hasBody: false };
        sections.push(current);
      }
      continue;
    }
    // A heading, comment, horizontal separator or empty table row is not section prose.
    if (containsBodyText(line)) {
      hasBody = true;
      if (current) current.hasBody = true;
    }
  }
  return { hasTitle, hasBody, sections, fence, comment };
}
