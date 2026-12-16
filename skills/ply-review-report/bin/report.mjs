import {basename, resolve} from 'node:path'
import {changes} from './changes.mjs'
import {render} from './view.mjs'
import {escape, inline} from './text.mjs'

export function collect(projects) {
  const files = [], missing = [], anchors = new Set()
  for (const {root, name = basename(resolve(root)), base, paths, notes, ideRoot = root, snapshot} of projects) {
    for (const entry of snapshot ?? changes(root, base, paths)) {
      const note = notes?.[entry.path]
      const annotations = note?.annotations
      if (!annotations?.length || annotations.some(a => !a.feature?.trim() || !a.review?.trim())) {
        missing.push(name + '/' + entry.path)
        continue
      }
      const id = note.id ?? 'cr-' + (files.length + 1)
      if (!/^[a-zA-Z][\w-]*$/.test(id)) throw Error('走读锚点无效：' + id)
      for (const anchor of [id, ...annotations.flatMap((_, i) => [id + '-n' + (i + 1), id + '-n' + (i + 1) + '-note'])]) {
        if (anchors.has(anchor)) throw Error('走读锚点重复：' + anchor)
        anchors.add(anchor)
      }
      for (const {issue} of annotations) {
        if (issue && !['title','severity','impact','cause','fix','verify'].every(key => issue[key]?.trim())) {
          throw Error('代码问题缺少标题、级别、影响、原因、修法或复验方法：' + entry.path)
        }
      }
      files.push({...entry, project:name, id, root:resolve(ideRoot), annotations})
    }
  }
  if (missing.length) throw Error('以下文件缺少行段标注：\n' + missing.join('\n'))
  return {files, anchors}
}

export function report({subject, verdict, business, goal, modifications, calls}, {files, anchors}, svg) {
  const title = escape(subject.trim()) + ' · 代码评审报告'
  const rows = calls.map(({caller,callee,effect,code}) => {
    if (code && !anchors.has(code)) throw Error('调用关系引用的代码标注不存在：' + code)
    const symbol = '<code>' + escape(callee) + '</code>'
    return `<tr><td><code>${escape(caller)}</code></td><td>${code ? `<a href="#${code}">${symbol}</a>` : symbol}</td><td>${inline(effect)}</td></tr>`
  })
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title>
<style>
body{margin:0;color:#1c3046;background:white;font:15px/1.65 system-ui,sans-serif;overflow-wrap:anywhere}
main{max-width:1400px;margin:auto;padding:24px clamp(14px,3vw,44px) 48px}
.cr-title{border-bottom:2px solid #173953;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;padding-bottom:14px}
.cr-title h1{margin:0;font-size:clamp(20px,2.2vw,28px);line-height:1.4}
.cr-title strong{color:${verdict === '通过' ? '#07664b':verdict === '通过，有非阻断问题' ? '#866009':'#a33525'};font-size:16px}
main>h2{margin:24px 0 10px;font-size:20px;break-after:avoid}
main>p{margin:6px 0}main>p b{margin-right:12px}
main>ul{margin:0 0 16px;padding-left:1.35em}
main>p code,main>ul code,.cr-calls code,.prr-notes code{font: .93em ui-monospace,monospace;background:#eff3f7;padding:1px 3px;border-radius:3px}
.cr-calls{width:100%;border-collapse:collapse;font-size:14px;table-layout:fixed}
.cr-calls th,.cr-calls td{text-align:left;vertical-align:top;padding:7px 10px;border-bottom:1px solid #d9e2ea}
.cr-calls th{background:#eef3f7}.cr-calls th:last-child{width:48%}.cr-calls a{color:#1559a3}
@media(max-width:600px){.cr-calls{font-size:13px}.cr-calls :is(td,th){padding:5px}}
@media print{main{padding:0}.cr-calls tr{break-inside:avoid}}
</style></head><body><main>
<header class="cr-title"><h1>${title}</h1><strong>${escape(verdict)}</strong></header>
<h2>业务逻辑</h2>
<p><b>业务功能</b>${inline(business)}</p>
<p><b>开发目标</b>${inline(goal)}</p>
<h2>技术方案</h2>
<ul>${modifications.map(change => '<li>' + inline(change) + '</li>').join('')}</ul>
${svg}
<h2>代码走读</h2>
${rows.length ? `<table class="cr-calls"><thead><tr><th>调用方</th><th>依赖</th><th>执行逻辑</th></tr></thead><tbody>${rows.join('')}</tbody></table>` : ''}
${files.length ? render(files) : '<p>无代码变更。</p>'}
</main></body></html>`
}
