import { inline } from './text.mjs';

const escape = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[char]));

const statusLabels = {
  A: '新增', M: '修改', D: '删除', R: '重命名', C: '复制', T: '类型变更', U: '冲突',
};

const keywords = new Set((
  'as async await break case catch class const continue def default do else enum export extends false ' +
  'finally fn for from function if impl import in interface let match mod new nil none null package ' +
  'priv pub raise return self static struct super switch this throw trait true try type typeof undefined ' +
  'unsafe use val var void where while with yield'
).split(' '));

const codeTokens = /\/\/.*|\/\*.*?(?:\*\/|$)|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b(?:0x[0-9a-f]+|\d+(?:\.\d+)?)\b|\b[A-Za-z_$][\w$]*\b/gi;
const shellTokens = new RegExp(`#[^\n]*|${codeTokens.source}`, 'gi');

function highlight(line, path) {
  const hashComment = /(?:\.(?:py|rb|sh|bash|zsh|ya?ml|toml)|(?:^|\/)Dockerfile)$/i.test(path);
  const tokens = hashComment ? shellTokens : codeTokens;
  let end = 0;
  let html = '';
  for (const match of line.matchAll(tokens)) {
    let token = match[0];
    html += escape(line.slice(end, match.index));
    end = match.index + token.length;
    const kind = token.startsWith('/') || token.startsWith('#') ? 'comment'
      : /^["'`]/.test(token) ? 'string'
        : /^\d/.test(token) ? 'number'
          : keywords.has(token) ? 'keyword' : '';
    token = escape(token);
    html += kind ? `<span class="prr-${kind}">${token}</span>` : token;
  }
  return html + escape(line.slice(end));
}

function parsePatch(patch) {
  const rows = [];
  let oldLine = 0, newLine = 0, oldLeft = 0, newLeft = 0;
  let added = 0, removed = 0;
  for (const line of patch.replace(/\r?\n$/, '').split(/\r?\n/)) {
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (hunk) {
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[3]);
      oldLeft = Number(hunk[2] ?? 1);
      newLeft = Number(hunk[4] ?? 1);
      rows.push({ kind: 'hunk', text: line });
      continue;
    }
    const sign = line[0];
    if ((oldLeft || newLeft) && (sign === ' ' || sign === '-' || sign === '+')) {
      const row = { kind: 'line', sign, text: line.slice(1) };
      if (sign !== '+') { row.oldLine = oldLine++; oldLeft--; }
      if (sign !== '-') { row.newLine = newLine++; newLeft--; }
      if (sign === '+') added++;
      if (sign === '-') removed++;
      rows.push(row);
    } else if (line && !/^(diff --git |index |--- |\+\+\+ )/.test(line)) {
      // File paths and status already appear in the heading; retain mode and binary changes.
      rows.push({ kind: 'meta', text: line });
    }
  }
  return { rows, added, removed };
}

function rowMarkup(row, file, focus) {
  const marking = focus?.length ? ` data-prr-focus="${focus.join(' ')}"` : '';
  if (row.kind !== 'line') return `<div class="prr-${row.kind}"${marking}><code>${escape(row.text)}</code></div>`;

  const candidateNumber = file.status !== 'D' && Number.isSafeInteger(row.newLine) && row.newLine > 0
    ? `<a class="prr-num" data-ply-line="${row.newLine}" href="#${escape(file.id)}" title="在 Ply 打开第 ${row.newLine} 行" aria-label="在 Ply 打开新文件第 ${row.newLine} 行">${row.newLine}</a>`
    : `<span class="prr-num">${row.newLine ?? ''}</span>`;
  return `<div class="prr-row${row.sign === '+' ? ' prr-add' : row.sign === '-' ? ' prr-del' : ''}"${marking}>` +
    `<span class="prr-num">${row.oldLine ?? ''}</span>${candidateNumber}<span class="prr-sign">${row.sign}</span><code>${highlight(row.text, file.path)}</code></div>`;
}

function statusMarkup(file) {
  const kind = Object.hasOwn(statusLabels, file.status) ? file.status : 'unknown';
  return `<span class="prr-status prr-status-${kind}" title="${statusLabels[kind] ?? '变更'}" aria-label="${statusLabels[kind] ?? '变更'}">${escape(file.status)}</span>`;
}

function treeMarkup(files) {
  const projects = new Map();
  for (const [index, file] of files.entries()) {
    if (!projects.has(file.project)) projects.set(file.project, { dirs: new Map(), entries: [] });
    let node = projects.get(file.project);
    const parts = file.path.split('/');
    for (const folder of parts.slice(0, -1)) {
      if (!node.dirs.has(folder)) {
        const child = { folder, dirs: new Map(), entries: [] };
        node.dirs.set(folder, child);
        node.entries.push(child);
      }
      node = node.dirs.get(folder);
    }
    node.entries.push({ file, index, name: parts.at(-1) });
  }
  function renderTree(node) {
    return `<ul class="prr-tree">${node.entries.map((entry) => {
      if (!entry.file) return `<li><span class="prr-folder">${escape(entry.folder)}/</span>${renderTree(entry)}</li>`;
      const { file, index, name } = entry;
      const findings = file.annotations.flatMap((note, offset) => note.issue ? [offset + 1] : []);
      const badge = findings.length ? `<a class="prr-issue-badge" href="#${escape(file.id)}-n${findings[0]}-note" title="跳到首个问题" aria-label="${escape(file.path)}：${findings.length} 个问题，跳到首个问题">!${findings.length}</a>` : '';
      return `<li class="prr-tree-file"><a class="prr-file" data-prr-index="${index}" href="#${escape(file.id)}" title="${escape(file.path)}"><span>${escape(name)}</span>${statusMarkup(file)}</a>${badge}</li>`;
    }).join('')}</ul>`;
  }
  return [...projects].map(([project, node]) => `<div class="prr-project"><strong>${escape(project)}</strong>${renderTree(node)}</div>`).join('');
}

function annotationRanges(file, rows) {
  const hasLines = rows.some((row) => row.kind === 'line');
  return file.annotations.map((note, index) => {
    const number = index + 1;
    const { line, end = line, side } = note;
    const field = side === 'old' ? 'oldLine' : 'newLine';
    const indices = [];
    if (line === undefined && end === undefined && !hasLines) {
      rows.forEach((_, offset) => indices.push(offset));
    } else if (Number.isSafeInteger(line) && Number.isSafeInteger(end) && line > 0 && end >= line) {
      rows.forEach((row, offset) => {
        if (row[field] >= line && row[field] <= end) indices.push(offset);
      });
      if (indices.length !== end - line + 1) indices.length = 0;
    }
    if (!indices.length) throw Error(`标注范围不在差异中：${file.project}/${file.path}（标注 ${number}）`);
    return { ...note, number, id: `${file.id}-n${number}`, indices, first: indices[0], last: indices.at(-1) };
  });
}

function annotationLabel({ number, line, end = line, side }) {
  return `标注 ${number} · ${line === undefined ? '文件说明' : `${side === 'old' ? '旧' : '新'}第 ${line}${end !== line ? `–${end}` : ''} 行`}`;
}

function issueMarkup(id, issue) {
  const popup = `${escape(id)}:issue`;
  const fields = [['影响', issue.impact], ['原因', issue.cause], ['修复建议', issue.fix], ['验证方式', issue.verify]];
  const cases = issue.cases?.length ? `<table class="prr-issue-cases">
    <caption>验证案例</caption><thead><tr>${['输入', '原行为', '当前行为', '验证意图'].map((label) => `<th scope="col">${label}</th>`).join('')}</tr></thead>
    <tbody>${issue.cases.map((item) => `<tr>${['input', 'before', 'after', 'intent'].map((key) => `<td>${inline(item[key])}</td>`).join('')}</tr>`).join('')}</tbody>
  </table>` : '';
  return `<div class="prr-note prr-issue">
    <h4>问题说明 <span class="prr-severity">${escape(issue.severity)}</span></h4>
    <p class="prr-issue-title">${inline(issue.title)}</p>
    <p><strong>影响：</strong>${inline(issue.impact)}</p>
    <button class="prr-finding" type="button" popovertarget="${popup}" aria-haspopup="dialog">查看详细分析</button>
    <div class="prr-popover" id="${popup}" popover="auto" role="dialog" aria-labelledby="${popup}-title">
      <header class="prr-popover-head"><h5 id="${popup}-title">${inline(issue.title)}</h5>
        <button type="button" popovertarget="${popup}" popovertargetaction="hide" autofocus>关闭</button></header>
      <dl>${fields.map(([label, value]) => `<dt>${label}</dt><dd>${inline(value)}</dd>`).join('')}</dl>
      ${issue.sample ? `<pre class="prr-sample"><code class="language-json">${highlight(issue.sample,'input.json')}</code></pre>` : ''}
      ${cases}
    </div>
  </div>`;
}

function noteMarkup(annotation) {
  const { id, number, feature, review, issue } = annotation;
  const note = (label, value) => `<div class="prr-note"><h4>${label}</h4><p>${inline(value) || '—'}</p></div>`;
  return `<section class="prr-note-card" id="${escape(id)}-note" data-prr-target="${number}" data-prr-focus="${number}">
    <a class="prr-marker" href="#${escape(id)}">${annotationLabel(annotation)} ↖</a>
    ${note('功能说明', feature)}${note('审查说明', review)}${issue ? issueMarkup(id, issue) : ''}
  </section>`;
}

function diffMarkup(file, rows, annotations) {
  const focus = new Map(), starts = new Map();
  const append = (map, key, value) => {
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(value);
  };
  for (const annotation of annotations) {
    append(starts, annotation.first, annotation);
    for (const offset of annotation.indices) append(focus, offset, annotation.number);
  }
  const groupMarkup = (first, last, notes = []) => `<div class="prr-columns">
    <div class="prr-code prr-diff">${rows.slice(first, last + 1).map((row, index) => {
      const offset = first + index;
      const markers = (starts.get(offset) ?? []).map((annotation) =>
        `<a class="prr-marker" id="${escape(annotation.id)}" data-prr-target="${annotation.number}" data-prr-focus="${annotation.number}" href="#${escape(annotation.id)}-note">${annotationLabel(annotation)} →</a>`).join('');
      return markers + rowMarkup(row, file, focus.get(offset));
    }).join('')}</div>
    <aside class="prr-notes"${notes.length ? ' aria-label="代码段说明"' : ' aria-hidden="true"'}>${notes.map(noteMarkup).join('')}</aside>
  </div>`;

  // Overlapping annotations share the same diff rows. Each annotation still highlights
  // only its own old or new lines, and all context stays in the original patch order.
  const groups = [];
  for (const annotation of [...annotations].sort((a, b) => a.first - b.first)) {
    const group = groups.at(-1);
    if (group && annotation.first <= group.last) {
      group.last = Math.max(group.last, annotation.last);
      group.notes.push(annotation);
    } else {
      groups.push({ first: annotation.first, last: annotation.last, notes: [annotation] });
    }
  }
  let offset = 0, html = '';
  for (const group of groups) {
    if (offset < group.first) html += groupMarkup(offset, group.first - 1);
    html += groupMarkup(group.first, group.last, group.notes);
    offset = group.last + 1;
  }
  if (offset < rows.length) html += groupMarkup(offset, rows.length - 1);
  return html;
}

function fileMarkup(file, index) {
  const { rows, added, removed } = parsePatch(file.patch);
  if (!rows.length) rows.push({ kind: 'meta', text: '无行级差异。' });
  const annotations = annotationRanges(file, rows);
  return `<article class="prr-sheet" data-prr-index="${index}" id="${escape(file.id)}" data-ply-root="${escape(file.root)}" data-ply-path="${escape(file.path)}">
  <header class="prr-file-head"><div><div class="prr-eyebrow">${escape(file.project)}</div>
  <h3>${statusMarkup(file)} <span>${escape(file.path)}</span></h3>
  ${file.oldPath && file.oldPath !== file.path ? `<p class="prr-old">原路径：${escape(file.oldPath)}</p>` : ''}</div>
  <div class="prr-stats"><span class="prr-add-count" title="新增行">+${added}</span> <span class="prr-del-count" title="删除行">−${removed}</span></div></header>
  <div class="prr-columns">
    <div class="prr-code-head"><span>旧</span><span>新</span><b>统一差异</b></div>
    <div class="prr-notes prr-notes-head">代码段说明</div>
  </div>
  <div aria-label="文件差异：${escape(file.path)}" role="region">${diffMarkup(file, rows, annotations)}</div>
  </article>`;
}

function styles(files) {
  const activeSheet = '.prr-sheet:is(:target,:has([data-prr-target]:target))';
  const targets = (sheet) => `${sheet}:target,${sheet} [data-prr-target]:target`;
  const current = [
    `.prr:not(:has(${targets('.prr-sheet')})) .prr-file[data-prr-index="0"]`,
    ...files.map((_, index) =>
      `.prr:has(${targets(`.prr-sheet[data-prr-index="${index}"]`)}) .prr-file[data-prr-index="${index}"]`),
  ].join(',\n');
  const selected = files.flatMap((file, index) => file.annotations.map((_, offset) => {
    const number = offset + 1;
    return `.prr .prr-sheet[data-prr-index="${index}"]:has([data-prr-target="${number}"]:target) [data-prr-focus~="${number}"]`;
  })).join(',\n');
  return `<style>
.prr{--prr-line:#dbe2ed;--prr-surface:#f7f9fc;--prr-text:#182638;--prr-muted:#4b5c73;--prr-action:#1559a3;--prr-n:5ch;--prr-sign:2ch;
  color:var(--prr-text);background:white;border:1px solid var(--prr-line);border-radius:11px;
  font:14px/1.5 system-ui,-apple-system,sans-serif;max-width:100%;margin:1.25rem 0;box-shadow:0 3px 12px #1429420b}
.prr *{box-sizing:border-box}
.prr a{color:var(--prr-action)}
.prr summary.prr-num::-webkit-details-marker{display:none}
.prr summary.prr-num:focus-visible,.prr a:focus-visible,.prr button:focus-visible,.prr [tabindex]:focus-visible{outline:2px solid #1559a3;outline-offset:-2px}
.prr .prr-banner{display:flex;align-items:baseline;gap:10px;padding:10px 15px;border-bottom:1px solid var(--prr-line)}
.prr .prr-banner strong{font-size:15px}
.prr .prr-banner span{color:var(--prr-muted);font-size:12px}
.prr .prr-layout{display:grid;grid-template-columns:minmax(135px,17%) minmax(0,1fr)}
.prr .prr-nav{min-width:0;border-right:1px solid var(--prr-line);background:var(--prr-surface);border-bottom-left-radius:10px}
.prr .prr-nav-inner{position:sticky;top:0;max-height:min(70vh,660px);overflow:auto;padding:10px 8px}
.prr .prr-project{margin:0 0 12px;overflow-wrap:anywhere}
.prr .prr-project:last-child{margin-bottom:0}
.prr .prr-project strong{display:block;padding:3px 6px;color:var(--prr-muted);font-size:12px}
.prr .prr-tree{list-style:none;margin:0;padding:0;font-size:13px}
.prr .prr-tree .prr-tree{margin-left:7px;padding-left:5px;border-left:1px solid var(--prr-line)}
.prr .prr-tree li{margin:0;padding:0}
.prr .prr-folder{display:block;padding:3px 5px;color:var(--prr-muted);font-size:12px}
.prr .prr-tree-file{display:flex;align-items:flex-start;gap:3px}
.prr .prr-file{display:flex;align-items:flex-start;justify-content:space-between;flex:1;min-width:0;gap:6px;border-radius:5px;
  padding:4px 5px;color:var(--prr-text);text-decoration:none;line-height:1.35}
.prr .prr-file:hover{background:#edf2fa}
.prr .prr-issue-badge,.prr .prr-severity{display:inline-block;flex:none;border-radius:4px;padding:1px 5px;color:#902c24;background:#fce4df;font-size:11px;font-weight:700}
.prr .prr-issue-badge{margin-block-start:3px;text-decoration:none}
.prr .prr-issue-badge:hover{background:#f8cfc7}
.prr .prr-status{display:inline-flex;align-items:center;justify-content:center;flex:none;vertical-align:baseline;
  font:650 11px/1.55 ui-monospace,monospace;min-width:1.65em;border-radius:4px;color:#394b63;background:#e9eef5}
.prr .prr-status-A{color:#145c36;background:#def4e8}
.prr .prr-status-D{color:#8f2d2a;background:#fae5e2}
.prr .prr-status-R,.prr .prr-status-C{color:#6b4386;background:#f3eafb}
.prr .prr-pages,.prr .prr-sheet{min-width:0}
.prr .prr-sheet{margin:0;padding:0;scroll-margin-top:16px}
.prr .prr-sheet+.prr-sheet{border-top:1px solid var(--prr-line)}
.prr .prr-file-head{display:flex;justify-content:space-between;align-items:center;gap:14px;padding:10px 13px;border-bottom:1px solid var(--prr-line);overflow-wrap:anywhere}
.prr .prr-eyebrow,.prr .prr-old{margin:0;color:var(--prr-muted);font-size:12px}
.prr .prr-file-head h3{display:flex;align-items:baseline;gap:7px;margin:2px 0;color:inherit;font:650 14px/1.4 ui-monospace,SFMono-Regular,Consolas,monospace}
.prr .prr-stats{display:flex;gap:8px;flex:none;font:600 12px/1.3 ui-monospace,monospace}
.prr .prr-add-count{color:#146238}.prr .prr-del-count{color:#983d33}
.prr .prr-columns{display:grid;grid-template-columns:minmax(0,1fr) minmax(180px,28%)}
.prr .prr-code{min-width:0;font:13px/1.48 ui-monospace,SFMono-Regular,Consolas,monospace}
.prr .prr-code-head,.prr .prr-row{display:grid;grid-template-columns:var(--prr-n) var(--prr-n) var(--prr-sign) minmax(0,1fr)}
.prr .prr-code-head{align-items:center;min-height:29px;background:var(--prr-surface);border-bottom:1px solid var(--prr-line);color:var(--prr-muted)}
.prr .prr-code-head span{text-align:center;font-size:11px}
.prr .prr-code-head b{grid-column:4;font:600 12px/1.5 system-ui,sans-serif}
.prr .prr-diff{tab-size:4}
.prr .prr-row{align-items:start;min-height:1.48em}
.prr .prr-num{display:block;text-align:right;padding-right:.65ch;color:var(--prr-muted);opacity:.92;font-variant-numeric:tabular-nums;user-select:none}
.prr :is(a,summary).prr-num{cursor:pointer;list-style:none;color:var(--prr-action);text-decoration:none}
.prr :is(a,summary).prr-num:hover{color:#09366c;background:#d9e8fb;text-decoration:underline}
.prr .prr-sign{text-align:center;user-select:none}
.prr .prr-diff code{font:inherit;color:inherit;background:none;border:0;padding:0;white-space:pre-wrap;overflow-wrap:anywhere}
.prr .prr-row code{padding-right:8px}
.prr .prr-add{background:#eaf7ef}.prr .prr-add .prr-sign{color:#146238}
.prr .prr-del{background:#fdefec}.prr .prr-del .prr-sign{color:#983d33}
.prr .prr-hunk,.prr .prr-meta{padding:3px 8px;overflow-wrap:anywhere}
.prr .prr-hunk{display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;color:#294e75;background:#ebf2fc;border-block:1px solid #dce8f7}
.prr .prr-meta{color:var(--prr-muted);font-size:12px}
.prr .prr-keyword{color:#6e3195;font-weight:600}.prr .prr-string{color:#135d43}
.prr .prr-number{color:#884414}.prr .prr-comment{color:#526373;font-style:italic}
.prr .prr-notes{min-width:0;border-left:1px solid var(--prr-line);background:#fcfdff}
.prr .prr-notes-head{padding:5px 10px;background:var(--prr-surface);border-bottom:1px solid var(--prr-line);color:var(--prr-muted);font-size:12px;font-weight:600}
.prr .prr-note-card{padding:8px 12px 10px;scroll-margin-top:16px;border-bottom:1px solid var(--prr-line)}
.prr .prr-marker{display:block;padding:3px 8px;scroll-margin-top:16px;background:#edf4ff;font:600 12px/1.5 system-ui,sans-serif;text-decoration:none}
.prr .prr-marker:hover{text-decoration:underline}
.prr .prr-note-card .prr-marker{margin-bottom:7px;border-radius:4px}
.prr .prr-note+.prr-note{margin-top:10px;padding-top:9px;border-top:1px solid var(--prr-line)}
.prr .prr-note h4{margin:0 0 4px;font:650 13px/1.45 system-ui,sans-serif;color:#354863}
.prr .prr-note p{margin:0;white-space:pre-wrap;overflow-wrap:anywhere}
.prr .prr-note .prr-issue-title{font-weight:650;margin-bottom:4px}
.prr .prr-finding,.prr .prr-popover-head button{padding:3px 7px;border:1px solid #b7cce5;border-radius:4px;color:var(--prr-action);background:#edf4ff;font:600 12px/1.45 system-ui,sans-serif;cursor:pointer}
.prr .prr-finding{margin-top:6px}
.prr .prr-finding:hover,.prr .prr-popover-head button:hover{background:#dceaff}
.prr .prr-popover{width:min(640px,calc(100vw - 24px));max-height:calc(100vh - 36px);overflow:auto;padding:14px 16px;border:1px solid var(--prr-line);
  border-radius:9px;background:white;color:var(--prr-text);box-shadow:0 10px 40px #14294236;overflow-wrap:anywhere}
.prr .prr-sample{white-space:pre-wrap;overflow-wrap:anywhere;padding:8px;background:#f1f5fa;font-size:13px}
.prr .prr-popover::backdrop{background:#1429422b}
.prr .prr-popover-head{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;border-bottom:1px solid var(--prr-line);padding-bottom:9px}
.prr .prr-popover-head h5{margin:0;font-size:15px}
.prr .prr-popover-head button{flex:none}
.prr .prr-popover dl{margin:10px 0 0}
.prr .prr-popover dt{margin-top:8px;font-weight:650}
.prr .prr-popover dd{margin:2px 0;white-space:pre-wrap}
.prr .prr-issue-cases{width:100%;border-collapse:collapse;table-layout:fixed;margin:10px 0 0;font-size:12px}
.prr .prr-issue-cases caption{text-align:left;font-weight:650;margin:0 0 4px}
.prr .prr-issue-cases th,.prr .prr-issue-cases td{border:1px solid var(--prr-line);padding:4px 6px;text-align:left;vertical-align:top;white-space:pre-wrap}
.prr .prr-issue-cases th{background:var(--prr-surface)}
.prr .prr-empty{margin:0;padding:14px;color:var(--prr-muted)}
@media(max-width:610px){
  .prr .prr-columns{grid-template-columns:minmax(0,1fr)}
  .prr .prr-notes{border-left:0;border-top:1px solid var(--prr-line)}
  .prr .prr-notes-head,.prr .prr-notes[aria-hidden]{display:none}
}
@media(max-width:550px){
  .prr .prr-layout{display:block}.prr .prr-nav{border-right:0;border-bottom:1px solid var(--prr-line);border-radius:0}
  .prr .prr-nav-inner{position:static;max-height:min(35vh,260px)}
}
@media screen{
  @supports selector(:has(*)){
    .prr .prr-pages:not(:has(${targets('>.prr-sheet')}))>.prr-sheet:not(:first-child),
    .prr .prr-pages:has(${targets('>.prr-sheet')})>.prr-sheet:not(${activeSheet}){display:none}
    .prr .prr-sheet+.prr-sheet{border-top:0}
    ${current}{background:#e2edff;color:#143d75;font-weight:650}
    ${selected ? `${selected}{box-shadow:inset 3px 0 #1559a3;background-image:linear-gradient(#2873d627,#2873d627)}` : ''}
  }
}
@media print{
  .prr{border:0;border-radius:0;box-shadow:none;print-color-adjust:exact;-webkit-print-color-adjust:exact}
  .prr .prr-banner,.prr .prr-nav{display:none}
  .prr .prr-layout,.prr .prr-columns{display:block}
  .prr .prr-sheet+.prr-sheet{margin-top:14pt}
  .prr .prr-file-head,.prr .prr-hunk,.prr .prr-note h4{break-after:avoid}
  .prr .prr-row{break-inside:avoid}
  .prr .prr-notes{border-left:0;padding-left:0}
  .prr .prr-notes-head,.prr .prr-finding,.prr .prr-popover-head{display:none}
  .prr .prr-popover{display:block;position:static;inset:auto;width:auto;max-height:none;overflow:visible;margin:0;padding:0;border:0;border-radius:0;box-shadow:none;overlay:none}
  .prr .prr-sample{white-space:pre-wrap;overflow-wrap:anywhere;padding:8px;background:#f1f5fa;font-size:13px}
.prr .prr-popover::backdrop{display:none}
  .prr .prr-popover dt,.prr .prr-issue-cases caption{break-after:avoid}
}
</style>`;
}

export function render(files) {
  return `<div class="prr">${styles(files)}
<div class="prr-banner"><strong>代码对照</strong><span>${files.length} 个文件</span></div>
${files.length ? `<div class="prr-layout"><nav class="prr-nav" aria-label="变更文件"><div class="prr-nav-inner">${treeMarkup(files)}</div></nav><div class="prr-pages">${files.map(fileMarkup).join('')}</div></div>` : '<p class="prr-empty">没有变更文件。</p>'}
</div>`;
}
