import assert from 'node:assert/strict'
import {test} from 'node:test'
import {renderPlanPreview} from '../src/ui/planPreview.ts'

test('方案统一渲染对照表、代码高亮，并仅桥接当前项目的源码位置',async()=>{
  const html=await renderPlanPreview([
    '# 围栏迁移',
    '',
    '| 原行为 | 迁移后 |',
    '| --- | --- |',
    '| PHP | Go |',
    '',
    '```json',
    '{"display": 1}',
    '```',
    '',
    '[处理入口](ply-source:%E5%85%B3%E8%81%94/internal/a%20b.go#L42)',
    '[项目外](ply-source:其他/internal/a.go#L2)',
    '[上级目录](ply-source:关联/%2e%2e/other.go#L2)',
    '[外部文档](https://docs.example.org/spec)',
    '![已嵌入图](data:image/png;base64,AA==) ![外部图](https://images.example.org/photo.png)',
    '<script>throw new Error("do not run")</script>',
  ].join('\n'),[{name:'关联',root:'/work/repo & code'}])
  assert.match(html,/<h1 id="围栏迁移">围栏迁移<\/h1>/)
  assert.match(html,/<th>原行为<\/th>[\s\S]*<td>Go<\/td>/)
  assert.match(html,/<code class="language-json">[\s\S]*<span class="tok-number">1<\/span>/)
  assert.match(html,/data-ply-root="\/work\/repo &amp; code" data-ply-path="internal\/a b.go"><a [^>]*data-ply-line="42"[^>]*>处理入口<\/a>/)
  assert.equal((html.match(/<a [^>]*data-ply-line=/g)||[]).length,1)
  assert.match(html,/项目外\s*上级目录/)
  assert.match(html,/<span class="plan-reference">外部文档 <code>https:\/\/docs\.example\.org\/spec<\/code><\/span>/)
  assert.match(html,/<img src="data:image\/png;base64,AA==" alt="已嵌入图"> 外部图/)
  assert.match(html,/&lt;script&gt;throw new Error/)
  assert.doesNotMatch(html,/<script\b|src="https:\/\/images\.example\.org/)
})
