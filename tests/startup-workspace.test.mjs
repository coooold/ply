import assert from 'node:assert/strict'
import {mkdtemp, rm} from 'node:fs/promises'
import {createRequire} from 'node:module'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {build} from 'esbuild'
import {seed} from '../src/data/seed.ts'
import {selectNode} from '../src/domain/requestFlow.ts'
import {request,thread} from '../src/domain/workflow.ts'

const require=createRequire(import.meta.url)
const fileTree=/<aside\b[^>]*aria-label="项目文件"/
const editor=/<section\b[^>]*aria-label="工作区"/
const editorTabs=/role="tablist"[^>]*aria-label="编辑器标签"/
function buttonNames(markup){
  return [...markup.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)].map(([,attributes,children])=>
    /\baria-label="([^"]*)"/.exec(attributes)?.[1]??children.replace(/<[^>]*>/g,'').trim())
}

test('启动时按已加载的工作区内容呈现首页、会话和文档',{timeout:10000},async t=>{
  const scratch=await mkdtemp(join(tmpdir(),'ply-startup-'))
  t.after(()=>rm(scratch,{recursive:true,force:true}))
  const bundle=join(scratch,'app.cjs')
  // 从真实入口走 load() 和 React 首次渲染。仅将浏览器挂载换为 React 的 HTML
  // 渲染器，并在 Tauri IPC 边界提供存档；不执行浏览器 effect 或绘制。
  await build({
    entryPoints:['src/main.tsx'],outfile:bundle,bundle:true,platform:'node',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"production"'},loader:{'.css':'empty'},
    plugins:[{name:'observe-first-render',setup(build){
      build.onResolve({filter:/^react-dom\/client$/},()=>({path:'mount',namespace:'first-render'}))
      build.onLoad({filter:/.*/,namespace:'first-render'},()=>({
        resolveDir:process.cwd(),
        contents:`import {renderToStaticMarkup} from 'react-dom/server'
          export const createRoot=()=>({render(element){
            try{globalThis.capturePlyMarkup.resolve(renderToStaticMarkup(element))}
            catch(error){globalThis.capturePlyMarkup.reject(error)}
          }})`
      }))
    }}]
  })
  async function render(snapshot=null,id='app.ply.desktop'){
    const mounted=Promise.withResolvers()
    globalThis.capturePlyMarkup=mounted
    globalThis.window={__TAURI__:{core:{invoke:async command=>{
      if(command==='plugin:app|identifier')return id
      if(command==='load')return snapshot&&{revision:1,data:JSON.stringify(snapshot)}
      throw Error('Unexpected desktop command: '+command)
    }}}}
    globalThis.document={documentElement:{style:{}},getElementById:()=>({})}
    globalThis.innerWidth=1280
    try{
      require(bundle)
      const markup=await mounted.promise
      assert.doesNotMatch(markup,/<p role="alert">无法打开工作区/,'工作区应成功加载')
      return markup
    }finally{
      delete require.cache[require.resolve(bundle)]
      for(const key of ['capturePlyMarkup','window','document','innerWidth'])delete globalThis[key]
    }
  }

  await t.test('首页没有 IDE，同时保留添加项目和开始对话入口',async()=>{
    const markup=await render()
    assert.match(markup,/>本地工作区<\/span>/)
    const testHome=await render(null,'app.ply.devtest')
    assert.match(testHome,/>本地工作区 · 测试<\/span>/)
    const buttons=buttonNames(markup)
    assert.ok(buttons.includes('开始对话'),'首页应允许直接开始独立会话')
    assert.ok(buttons.includes('添加本地项目'),'首页应保留添加项目的入口')
    assert.equal(fileTree.test(markup),false,'未登记项目时不应渲染 IDE 文件树')
    assert.doesNotMatch(markup,editorTabs)
    assert.doesNotMatch(markup,editor,'未登记项目时不应保留空白编辑区')
  })

  await t.test('已有项目即使文件尚未加载也保留 IDE，并恢复关联会话的文件标签和消息草稿',async()=>{
    const w=seed()
    const project={name:'已登记项目',root:'/fixture/project'}
    w.projects=[project]
    const home=await render(w)
    assert.match(home,fileTree)
    assert.match(home,editor)
    assert.match(home,/>已登记项目<\/span>/)

    w.chat=0
    w.chats.push({...thread(),title:'已保存的会话',draft:'还没发送的消息',projects:[project],
      editor:{active:0,tabs:[{...project,path:'restored.ts'}]}})
    const reopened=await render(w)
    assert.match(reopened,/<section\b[^>]*aria-label="已保存的会话"/)
    assert.match(reopened,/<textarea\b[^>]*aria-label="输入消息"[^>]*>还没发送的消息<\/textarea>/)
    assert.match(reopened,/<button\b[^>]*role="tab"[^>]*aria-label="restored\.ts"[^>]*aria-selected="true"/)
  })

  await t.test('零登记项目不阻止打开需求已保存的方案',async()=>{
    const w=seed()
    const r=request('启动方案夹具','',w.settings,'保留这份产品方案','可以打开产品方案')
    w.requests.push(r)
    selectNode(w,r,'product')
    const markup=await render(w)
    assert.match(markup,editorTabs)
    assert.match(markup,/<button\b[^>]*role="tab"[^>]*aria-label="product\.md"[^>]*aria-selected="true"/)
    assert.match(markup,/role="tabpanel"/)
  })
})
