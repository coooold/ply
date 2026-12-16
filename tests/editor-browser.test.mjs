import {test} from 'node:test'
import assert from 'node:assert/strict'
import {seed} from '../src/data/seed.ts'
import {request} from '../src/domain/workflow.ts'
import {setRequestProjects} from '../src/domain/directories.ts'
import {planFiles,requestPlanPath,requestReviewReportPath} from '../src/domain/planFiles.ts'

// PLY_EDITOR_PLAYWRIGHT=/absolute/path/playwright/index.mjs PLY_EDITOR_CHANNEL=chrome node --test tests/editor-browser.test.mjs
const browserDriver=process.env.PLY_EDITOR_PLAYWRIGHT
if(browserDriver)test('发布版 CSP 下的编辑器',{timeout:30000},async t=>{
  const {mkdtemp,readFile,rm}=await import('node:fs/promises')
  const {join}=await import('node:path')
  const {tmpdir}=await import('node:os')
  const {buildFrontend}=await import('../scripts/build.mjs')
  const engines=await import(browserDriver)
  const outdir=await mkdtemp(join(tmpdir(),'ply-editor-'))
  t.after(()=>rm(outdir,{recursive:true,force:true}))
  await buildFrontend({outdir})
  const browser=await engines[process.env.PLY_EDITOR_ENGINE??'chromium'].launch({channel:process.env.PLY_EDITOR_CHANNEL})
  t.after(()=>browser.close())
  const config=JSON.parse(await readFile(new URL('../src-tauri/tauri.conf.json',import.meta.url),'utf8'))
  const nonce='77682559490792'
  const html=(await readFile(join(outdir,'index.html'),'utf8')).replace('<style ','<style nonce="'+nonce+'" ')
  const csp=config.app.security.csp.replace(/style-src[^;]*/,directive=>directive+" 'nonce-"+nonce+"'")
  async function open(t,w,sources,report){
    const page=await browser.newPage({viewport:{width:1280,height:800}})
    t.after(()=>page.close())
    await page.route('https://ply.test/**',async route=>{
      const path=new URL(route.request().url()).pathname
      if(path==='/')return route.fulfill({contentType:'text/html',headers:{'Content-Security-Policy':csp},body:html})
      if(['/app.js','/app.css','/searchWorker.js','/mermaid.min.js'].includes(path))return route.fulfill({path:join(outdir,path)})
      if(path==='/report.js')return route.fulfill({contentType:'application/javascript',body:'parent.document.body.dataset.reportRan="true"'})
      return route.fulfill({status:404})
    })
    w.settings.locale='zh-CN'
    await page.addInitScript(({w,sources,report})=>{
      window.planWrites=[]
      window.__TAURI__={core:{async invoke(command,{root,path,text}={}){
        if(command==='load')return {revision:1,data:JSON.stringify(w)}
        if(command==='save')return 2
        if(command==='list_project')return {...w.projects.find(project=>project.root===root),branch:'main',head:'head',paths:Object.keys(sources[root]??{}),truncated:false}
        if(command==='read_project'&&sources[root]?.[path])return sources[root][path]
        if(command==='read_plan_file')return root===report?.root&&path===report.source.path?report.source:null
        if(command==='write_plan_file'){
          window.planWrites.push({root,path,text})
          return {path,text,base:'',head:'head',branch:'main'}
        }
        if(command==='agent_availability')return {Codex:true,Claude:true}
        if(command==='storage_info')return ['', '', null]
        throw Error('意外 IPC：'+command+' '+root+' '+path)
      }}}
    },{w,sources,report})
    await page.goto('https://ply.test/')
    return page
  }

  await t.test('Go 源码与行号对齐，并保留语法高亮',async t=>{
    const w=seed(),project={name:'go-fixture',root:'/fixtures/go'}
    const path='main.go',source={path,text:'package main\n\nfunc main() {\n\tprintln("hello")\n}\n',base:'',head:'head',branch:'main'}
    w.projects=[project]
    w.editor={active:0,tabs:[{...project,path}]}
    const page=await open(t,w,{[project.root]:{[path]:source}})
    const code=page.getByRole('textbox',{name:path,exact:true})
    await code.waitFor({timeout:5000})
    await page.waitForFunction(path=>{
      const el=[...document.querySelectorAll('[role="textbox"]')].find(node=>node.getAttribute('aria-label')===path)
      if(!el)return false
      const line=el.querySelector('.cm-line')
      const keyword=line?.querySelector('span')
      const gutter=el.parentElement.querySelector('.cm-lineNumbers')
      if(!keyword||!gutter)return false
      const rows=[...gutter.children].filter(row=>row.style.visibility!=='hidden')
      const lines=[...el.querySelectorAll('.cm-line')]
      const y=node=>node.getBoundingClientRect().top
      return gutter.getBoundingClientRect().right<=el.getBoundingClientRect().left&&
        rows.length>1&&rows.length===lines.length&&rows.every((row,index)=>Math.abs(y(row)-y(lines[index]))<1)&&
        getComputedStyle(keyword).color!==getComputedStyle(line).color
    },path,{timeout:3000})
  })

  async function editorLayout(page){
    const tree=page.getByRole('complementary',{name:'项目文件',exact:true})
    const tabs=page.getByRole('tablist',{name:'编辑器标签'})
    const chat=page.locator('#workspace-chat')
    await Promise.all([tree,tabs,chat].map(part=>part.waitFor({state:'visible',timeout:5000})))
    return Promise.all([tree,tabs,chat].map(part=>part.boundingBox()))
  }

  await t.test('代码评审预览沿用 IDE 布局，仅跳转到关联项目的指定行',async t=>{
    const w=seed()
    const primary={name:'主项目',root:'/fixtures/primary'}
    const related={name:'关联项目',root:'/fixtures/related'}
    const outside={name:'未关联项目',root:'/fixtures/outside'}
    w.projects=[primary,related,outside]
    const r=request('走读',primary.name)
    setRequestProjects(r,[primary,related])
    const report=requestReviewReportPath(r)
    r.editor={active:0,tabs:[report]}
    w.requests=[r]
    const path='main.go'
    const source=(text,path='main.go')=>({path,text,base:'',head:'head',branch:'main'})
    const reportSource=source(`<!doctype html><style>#walkthrough{color:rgb(3, 4, 5)}</style>
      <script src="/report.js"></script>
      <a href="#walkthrough">前往代码走读</a>
      <main class="prr" id="walkthrough">
        <article data-ply-root="${outside.root}" data-ply-path="${path}">
          <a data-ply-line="3" href="#unrelated">未关联项目第 3 行</a>
        </article>
        <article data-ply-root="${related.root}" data-ply-path="../outside/${path}">
          <a data-ply-line="3" href="#traversal">项目外路径</a>
        </article>
        <article data-ply-root="${related.root}" data-ply-path="${path}">
          <a data-ply-line="0" href="#invalid">无效行号</a>
          <a data-ply-line="3" href="#walkthrough"><span>关联项目第 3 行</span></a>
        </article>
      </main>`,report.path)
    const page=await open(t,w,{
      [primary.root]:{[path]:source('package main\n\n// 主项目\n')},
      [related.root]:{[path]:source('package main\n\n// 关联项目\n// 第 4 行\n')},
      [outside.root]:{[path]:source('package main\n\n// 未关联项目\n')}
    },{root:report.root,source:reportSource})
    const preview=page.frameLocator('iframe.html-preview')
    const walkthrough=preview.locator('#walkthrough')
    await walkthrough.waitFor({timeout:5000})
    const layout=await editorLayout(page)
    assert.equal(await walkthrough.evaluate(el=>getComputedStyle(el).color),'rgb(3, 4, 5)')
    assert.equal(await page.locator('body').getAttribute('data-report-ran'),null)
    await preview.getByRole('link',{name:'前往代码走读'}).click()
    await preview.locator('#walkthrough:target').waitFor({timeout:3000})
    for(const name of ['未关联项目第 3 行','项目外路径','无效行号']){
      await preview.getByText(name,{exact:true}).click()
      assert.equal(await walkthrough.evaluate(el=>el.ownerDocument.location.hash),'#walkthrough')
      assert.equal(await page.getByRole('tab',{name:'review.html'}).getAttribute('aria-selected'),'true')
    }
    await preview.getByText('关联项目第 3 行',{exact:true}).click()
    const code=page.getByRole('textbox',{name:path,exact:true})
    await code.locator('.cm-activeLine').getByText('// 关联项目',{exact:true}).waitFor({timeout:5000})
    assert.equal(await page.getByRole('tab',{name:path}).getAttribute('aria-selected'),'true')
    assert.deepEqual(await editorLayout(page),layout)
    await page.getByRole('tab',{name:'review.html'}).click()
    await preview.locator('summary[data-ply-line="3"]').filter({hasText:/^关联项目第 3 行$/}).press('Enter')
    await code.locator('.cm-activeLine').getByText('// 关联项目',{exact:true}).waitFor({timeout:5000})
  })

  await t.test('产品和技术方案在 IDE 内预览，图和源码定位不替代 Markdown 编辑',async t=>{
    const w=seed(),primary={name:'主项目',root:'/fixtures/primary'}
    const related={name:'关联项目',root:'/fixtures/related'}
    w.projects=[primary,related]
    const r=request('围栏消息迁移',primary.name)
    setRequestProjects(r,[primary,related])
    const product=requestPlanPath(r,planFiles.product),technical=requestPlanPath(r,planFiles.technical)
    const path='internal/worker.go'
    const href='ply-source:'+encodeURIComponent(related.name)+'/'+path+'#L3'
    r.tasks[0].files[0].text='# 围栏限单产品需求\n\n| 场景 | 原有行为 | 目标行为 |\n| --- | --- | --- |\n| 骑手在线且受限 | 展示卡片 | 保持不变 |\n'
    r.tasks[1].files[0].text=[
      '# 围栏消息技术方案',
      '',
      '```mermaid',
      'flowchart TD',
      '  A[处理围栏事件] --> B[发送卡片]',
      '```',
      '',
      '[消息消费者第 3 行]('+href+')',
    ].join('\n')
    r.editor={active:0,tabs:[product,technical]}
    w.requests=[r]
    const page=await open(t,w,{[related.root]:{[path]:{
      path,text:'package worker\n\n// 消费围栏消息\n',base:'',head:'head',branch:'main',
    }}})
    const preview=page.frameLocator('iframe.html-preview')
    await preview.getByRole('heading',{name:'围栏限单产品需求'}).waitFor({timeout:5000})
    await preview.getByRole('cell',{name:'保持不变'}).waitFor({timeout:5000})
    const layout=await editorLayout(page)
    await page.getByRole('tab',{name:planFiles.technical}).click()
    await preview.locator('svg').getByText('发送卡片',{exact:true}).waitFor({timeout:8000})
    await preview.getByText('消息消费者第 3 行',{exact:true}).click()
    const code=page.getByRole('textbox',{name:path,exact:true})
    await code.locator('.cm-activeLine').getByText('// 消费围栏消息',{exact:true}).waitFor({timeout:5000})
    assert.deepEqual(await editorLayout(page),layout)
    await page.getByRole('tab',{name:planFiles.technical}).click()
    await page.getByRole('button',{name:'源码',exact:true}).click()
    const markdown=page.getByRole('textbox',{name:technical.path,exact:true})
    await markdown.locator('.cm-line').first().getByText('围栏消息技术方案').waitFor({timeout:5000})
    await page.getByRole('button',{name:'所见即所得',exact:true}).click()
    assert.equal(await markdown.getByRole('link',{name:'消息消费者第 3 行'}).getAttribute('href'),href)
    await markdown.press('Control+Home')
    await page.keyboard.insertText('修订后的')
    await page.waitForFunction(({root,path,href})=>window.planWrites.some(file=>file.root===root&&file.path===path&&
      file.text.startsWith('# 修订后的围栏消息技术方案')&&file.text.includes(href)&&file.text.includes('flowchart TD')),{...technical,href},{timeout:5000})
    await page.getByRole('button',{name:'预览',exact:true}).click()
    await preview.getByRole('heading',{name:'修订后的围栏消息技术方案'}).waitFor({timeout:5000})
    assert.deepEqual(await editorLayout(page),layout)
    await preview.getByText('消息消费者第 3 行',{exact:true}).click()
    await code.locator('.cm-activeLine').getByText('// 消费围栏消息',{exact:true}).waitFor({timeout:5000})
  })
})
