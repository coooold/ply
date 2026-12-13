import {launchBrowser} from './diagnostics/evidence.mjs'
import {editingKeys} from './fixtures/editing-keys.mjs'
import assert from 'node:assert/strict'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {mkdir} from 'node:fs/promises'
import {openRequestWorkspace} from './desktop-fixture.mjs'

await mkdir('.cache',{recursive:true})
const browser=await launchBrowser()
const page=await browser.newPage({viewport:{width:1280,height:800}})
page.setDefaultTimeout(4000)
const errors=[]
page.on('pageerror',e=>errors.push(e.message))
const button=name=>page.getByRole('button',{name,exact:true})
const click=name=>button(name).click()
const saved=()=>page.evaluate(()=>JSON.parse(sessionStorage.getItem('local')||'null'))
const choose=project=>page.evaluate(p=>{window.selection=p},project)
const git={root:'C:/dev/atlas',name:'atlas',branch:'main',head:'df647cd8',paths:['src/index.ts','README.md'],folder:false,truncated:false,changes:[
  {path:'src/index.ts',index:'M',worktree:' '},
  {path:'src/obsolete.ts',index:' ',worktree:'D'},
  {path:'README.md',index:' ',worktree:'M'}
]}
const folder={...git,root:'D:/docs/atlas',folder:true,head:'',branch:'',paths:['intro.md'],changes:[]}
const related={...git,root:'D:/src/atlas',paths:['intro.md'],changes:[]}
const url=pathToFileURL(resolve(process.env.PLY2_DIST??'dist','index.html')).href
try{
  await page.goto(url)
  await page.getByRole('alert').filter({hasText:'桌面应用'}).waitFor()
  assert.equal(await button('添加本地项目').count(),0)
  await page.addInitScript(({git,folder,related})=>{
    window.calls=[]
    window.__TAURI__={core:{invoke:async(method,args)=>{
      window.calls.push({method,args})
      if(method==='load')return sessionStorage.local?{revision:1,data:sessionStorage.local}:null
      if(method==='save'){sessionStorage.local=args.data;return args.expected+1}
      if(method==='choose_project'){
        if(typeof window.selection==='string')throw Error(window.selection)
        return window.selection??null
      }
      if(method==='finish_project')return
      if(method==='prepare_git_flow')return args.roots.map((root,index)=>({
        projectId:'p'+(index+1),projectRoot:root,workspaceRoot:root,
        mode:args.mode,defaultBranch:'main',branch:'main'
      }))
      if(method==='verify_git_flow'){
        if(window.gitFlowError)throw Error(window.gitFlowError)
        return
      }
      if(method==='list_project'){
        const project=[git,folder,related].find(p=>p.root===args.root)
        if(!project)throw Error('测试项目未定义')
        if(project===git&&window.refreshedGit)return {...git,...window.refreshedGit}
        return project
      }
      if(method==='read_project')return {path:args.path,text:window.savedSource??'# Hello',base:'# Hello',branch:git.branch,head:git.head}
      if(method==='read_plan_file')return JSON.parse(sessionStorage.getItem(args.root+'/'+args.path))
      if(method==='write_plan_file'){
        const source={path:args.path,text:args.text,base:'',branch:args.branch??'main',head:git.head}
        sessionStorage.setItem(args.root+'/'+args.path,JSON.stringify(source))
        return source
      }
      if(method==='write_project'){
        window.savedSource=args.text
        window.refreshedGit.changes.push({path:args.path,index:' ',worktree:'M'})
        return
      }
      if(method==='read_project_diff')return {
        path:args.path,
        base:args.path==='src/obsolete.ts'?'const obsolete = true\n':'# Original\n',
        text:args.path==='src/obsolete.ts'?'':'# Updated\n',
        branch:git.branch,head:git.head
      }
      if(method==='ask')return JSON.stringify({title:'整理说明',goal:'说明',criteria:['可读'],implementation:'编辑',verification:['检查']})
      throw Error(method)
    }}}
  },{git,folder,related})
  await page.reload()
  await button('添加本地项目').waitFor()
  await page.screenshot({path:'.cache/local-start.png'})
  await click('添加本地项目')
  assert.equal(await saved(),null)
  await choose('无法访问目录')
  await click('添加本地项目')
  await page.getByRole('alert').filter({hasText:'无法访问目录'}).waitFor()
  await choose(git)
  await click('选择其他目录')
  await page.getByLabel('项目显示名称').waitFor()
  await page.screenshot({path:'.cache/local-review.png'})
  await page.keyboard.press('Escape')
  await page.locator('dialog').waitFor({state:'detached'})
  assert.equal(await saved(),null)
  assert.deepEqual(await page.evaluate(()=>window.calls.at(-1).args),{root:git.root,accept:false})
  await click('添加本地项目')
  await click('添加项目')
  await click('README.md')
  const markdown=page.locator('.file-pane .markdown-body[contenteditable=true]')
  await markdown.waitFor()
  assert.equal((await saved()).requests.length,0)
  const tree=page.locator('.ide-file-tree')
  const row=name=>tree.getByRole('button',{name,exact:true})
  assert.equal(await row('atlas').getAttribute('aria-description'),'3 个 Git 文件变更')
  assert.equal(await row('README.md').getAttribute('aria-description'),'Git 未暂存修改')
  assert.equal(await row('src').getAttribute('aria-description'),'2 个 Git 文件变更')
  await row('src').click()
  assert.equal(await row('index.ts').getAttribute('aria-description'),'Git 已暂存修改')
  await row('README.md').click({button:'right'})
  await page.getByRole('menuitem',{name:'查看 Git 差异'}).click()
  await page.locator('.patch').getByText('+ # Updated').waitFor()
  const diff=page.getByRole('tab',{name:'README.md · Git 差异'})
  assert.equal(await diff.getAttribute('aria-selected'),'true')
  assert.equal(await page.locator('dialog[open]').count(),0)
  await page.keyboard.press('Escape')
  await row('README.md').click({button:'right'})
  await page.getByRole('menuitem',{name:'查看 Git 差异'}).click()
  assert.equal(await diff.count(),1)
  await click('打开原文件')
  await page.locator('.patch').waitFor({state:'detached'})
  await diff.click()
  await page.locator('.patch').getByText('+ # Updated').waitFor()
  await page.waitForFunction(()=>JSON.parse(sessionStorage.local).editor.tabs.some(tab=>tab.diff==='git'))
  await page.reload()
  await page.locator('.patch').getByText('+ # Updated').waitFor()
  await click('关闭 README.md · Git 差异')
  if(!await row('obsolete.ts').isVisible())await row('src').click()
  await row('obsolete.ts').click()
  await page.locator('.patch').getByText('− const obsolete = true').waitFor()
  assert.equal(await page.locator('dialog[open]').count(),0)
  await click('关闭 obsolete.ts · Git 差异')
  await page.locator('.patch').waitFor({state:'detached'})
  assert.equal(await page.evaluate(()=>window.calls.some(x=>x.method==='read_project'&&x.args.path==='src/obsolete.ts')),false)
  await page.evaluate(()=>{window.refreshedGit={paths:['src/index.ts','src/new.php','README.md'],changes:[{path:'src/new.php',index:'?',worktree:'?'}]}})
  await click('刷新 atlas')
  await row('new.php').waitFor()
  assert.equal(await row('obsolete.ts').count(),0)
  assert.equal(await row('README.md').getAttribute('aria-description'),null)
  assert.equal(await row('new.php').getAttribute('aria-description'),'Git 未跟踪')
  assert.equal(await row('src').getAttribute('aria-description'),'1 个 Git 文件变更')
  await markdown.press(editingKeys.documentEnd)
  await markdown.press('!')
  await click('保存')
  await row('README.md').and(tree.locator('[aria-description="Git 未暂存修改"]')).waitFor()
  assert.equal(await page.evaluate(()=>window.savedSource),'# Hello!')
  await choose(git)
  await click('添加本地项目')
  await page.getByRole('alert').filter({hasText:'项目已添加'}).waitFor()
  await click('取消')
  await click('新建需求')
  const brief=page.getByLabel('需求内容或链接')
  await brief.fill('整理说明')
  await choose(folder)
  await page.locator('.requestDialog').getByRole('button',{name:'添加本地项目'}).click()
  await page.getByRole('alert').filter({hasText:'Git 项目根目录'}).waitFor()
  assert.equal(await button('添加项目').count(),0)
  assert.ok(!(await saved()).projects.some(p=>p.root===folder.root))
  await choose(related)
  await click('选择其他目录')
  await page.getByLabel('项目显示名称').waitFor()
  assert.ok(await button('添加项目').isDisabled())
  await page.getByLabel('项目显示名称').fill('atlas-service')
  await click('添加项目')
  assert.equal(await brief.inputValue(),'整理说明')
  await button('移除 atlas-service').waitFor()
  await click('创建需求')
  await button('intro.md').waitFor()
  assert.deepEqual((await saved()).requests[0].projectRoots,[git.root,related.root])
  const lastAsk=()=>page.evaluate(()=>window.calls.filter(x=>x.method==='ask').at(-1).args)
  await page.waitForFunction(()=>window.calls.some(x=>x.method==='ask'))
  assert.deepEqual((await lastAsk()).directories,{cwd:git.root,related:[related.root]})
  const inherited=page.locator('.chat-directory [title^="继承自需求"]')
  assert.match(await inherited.innerText(),/atlas/)
  await page.getByLabel('输入消息').fill('保留我的输入')
  await click('intro.md')
  await markdown.waitFor()
  await page.evaluate(folder=>{
    const w=JSON.parse(sessionStorage.local)
    w.projects.push(folder)
    sessionStorage.local=JSON.stringify(w)
  },folder)
  await page.reload()
  await button('intro.md').waitFor()
  assert.equal(await page.getByLabel('输入消息').inputValue(),'保留我的输入')
  assert.deepEqual(await page.locator('.project-root .line span').allTextContents(),['atlas','atlas-service'])
  assert.equal(await page.evaluate(root=>window.calls.some(x=>x.method==='list_project'&&x.args.root===root),folder.root),false)
  const requirement=await openRequestWorkspace(page,'整理说明')
  assert.deepEqual(await requirement.locator('.project-links-entry small').allTextContents(),
    ['main',git.root,'main',related.root])
  assert.equal(await requirement.getByLabel('关联已有项目').count(),0)
  await page.keyboard.press('Escape')
  await page.evaluate(()=>{window.gitFlowError='当前分支与需求不符'})
  await page.getByLabel('输入消息').press('Enter')
  await page.getByText('Error: 当前分支与需求不符',{exact:true}).waitFor()
  assert.equal(await page.getByLabel('输入消息').inputValue(),'保留我的输入')
  assert.equal(await page.evaluate(()=>window.calls.some(x=>x.method==='ask')),false)
  await click('新建会话')
  assert.equal(await treeFiles(),0)
  await click('管理关联项目 新会话')
  const projects=page.getByRole('dialog',{name:'关联项目'})
  assert.equal(await projects.getByRole('option',{name:/D:\/docs\/atlas/}).count(),0)
  await projects.getByLabel('关联已有项目').selectOption(related.root)
  await projects.getByLabel('关联已有项目').selectOption(git.root)
  await choose(folder)
  await projects.getByRole('button',{name:'添加本地项目'}).click()
  await page.getByRole('alert').filter({hasText:'Git 项目根目录'}).waitFor()
  await page.keyboard.press('Escape')
  await page.waitForFunction(()=>JSON.parse(sessionStorage.local).chats[0].projects.length===2)
  await page.evaluate(folder=>{
    const w=JSON.parse(sessionStorage.local)
    w.chats[0].projects.unshift({name:'历史项目名'},{name:folder.name,root:folder.root})
    sessionStorage.local=JSON.stringify(w)
  },folder)
  await page.reload()
  await page.getByLabel('输入消息').fill('查看文档')
  await page.getByLabel('输入消息').press('Enter')
  await page.waitForFunction(()=>window.calls.some(x=>x.method==='ask'&&x.args.prompt.includes('查看文档')))
  assert.deepEqual((await lastAsk()).directories,{cwd:related.root,related:[git.root]})
  assert.deepEqual((await saved()).chats[0].projects.slice(0,2),[{name:'历史项目名'},{name:folder.name,root:folder.root}])
  await click('新建需求')
  assert.deepEqual(await page.locator('.linkedProject span').allTextContents(),['atlas-service','atlas'])
  await click('取消')
  assert.deepEqual(errors,[])
  console.log('PASS Git 项目管理、重启恢复、会话关联，以及文件变更标记、差异和刷新')
  async function treeFiles(){return page.locator('.ide-file-group').count()}
}catch(e){
  await page.screenshot({path:'.cache/local-failure.png'})
  throw e
}finally{await browser.close()}
