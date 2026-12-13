import {launchBrowser} from './diagnostics/evidence.mjs'
import {pathToFileURL} from 'node:url'
import {resolve} from 'node:path'
import assert from 'node:assert/strict'
import {seed} from '../src/data/seed.ts'
import {openRequestWorkspace} from './desktop-fixture.mjs'

const browser=await launchBrowser()
const page=await browser.newPage({viewport:{width:1280,height:800}})
page.setDefaultTimeout(5000)
const errors=[]
page.on('pageerror',e=>errors.push(e.message))
const btn=name=>page.getByRole('button',{name,exact:true})
const click=name=>btn(name).click()
const selectProject=name=>page.locator('.projectOptions').getByRole('button',{name,exact:true}).click()
const brief=page.getByLabel('需求内容或链接')
const saved=()=>page.evaluate(()=>JSON.parse(sessionStorage.workspace))
const input=page.getByLabel('输入消息')
try{
  const w=seed()
  w.projects=[{name:'网站',root:'C:/web'},{name:'订单服务',root:'D:/orders'},{name:'文档',root:'C:/docs',folder:true}]
  w.settings.planner='Claude'
  w.settings.plannerModel='sonnet'
  await page.addInitScript(initial=>{
    window.calls=[]
    sessionStorage.workspace??=JSON.stringify(initial)
    window.__TAURI__={core:{invoke:async(method,args)=>{
      window.calls.push({method,args})
      if(method==='load')return {revision:0,data:sessionStorage.workspace}
      if(method==='save'){sessionStorage.workspace=args.data;return args.expected+1}
      if(method==='storage_info')return ['D:/Ply2 Data',sessionStorage.nextRoot??'D:/Ply2 Data',null]
      if(method==='choose_storage_root')return 'E:/工作目录'
      if(method==='configure_storage'){sessionStorage.nextRoot=args.root;return args.root}
      if(method==='list_project')return {root:args.root,name:'repo',branch:'main',head:'abc123',paths:['src/app.ts'],truncated:false}
      if(method==='prepare_git_flow'){
        if(window.blocked)throw Error('请先处理未提交或未跟踪的文件')
        return args.roots.map((root,i)=>({
          projectId:'p'+(i+1),projectRoot:root,mode:args.mode,defaultBranch:'main',
          workspaceRoot:args.mode==='worktree'?'D:/Ply2 Data/worktrees/'+args.id+'/p'+(i+1):root,
          branch:args.mode==='default'?'main':'ply2/'+args.id
        }))
      }
      if(method==='verify_git_flow'||method==='activate_git_flow')return
      if(method==='read_plan_file')return JSON.parse(sessionStorage.getItem(args.root+'/'+args.path))
      if(method==='write_plan_file'){
        const source={path:args.path,text:args.text,base:'',branch:args.branch??'main',head:'abc123'}
        sessionStorage.setItem(args.root+'/'+args.path,JSON.stringify(source))
        return source
      }
      if(method==='finish_git_flow'){
        if(window.conflict)throw Error('合并到 main 会产生冲突')
        return
      }
      if(method==='auto_merge_git_flow'){
        if(sessionStorage.autoMerge==='dirty')throw Error('请先处理未提交或未跟踪的文件')
        if(sessionStorage.autoMerge==='conflict')return {status:'conflict',conflicts:[{workspace:args.workspaces[0],files:['src/订单 导出.ts']}]}
        return {status:'merged'}
      }
      if(method==='snapshot_task_changes')return []
      if(method==='read_project')return {path:args.path,head:'abc123',branch:'ply2/'+JSON.parse(sessionStorage.workspace).requests[1].gitFlow.id,text:'value',base:''}
      if(method==='write_project')return
      if(method==='read_requirement_link'){
        if(!window.canRead)throw Error('链接需要登录')
        return '<script>window.untrusted=1</script><article>仅导出当前地区的订单</article>'
      }
      if(method==='ask'){
        if(args.prompt.includes('解决与默认分支的 Git 合并冲突'))return '已暂存冲突处理结果。'
        const result=JSON.stringify({title:'订单导出',goal:'按地区导出订单',criteria:['仅导出当前地区'],implementation:'按地区过滤',verification:['核对 CSV 记录']})
        if(args.prompt.includes('延迟'))return new Promise(resolve=>window.reply=()=>resolve(result))
        return result
      }

      throw Error(method)
    }}}
  },w)
  await page.goto(pathToFileURL(resolve(process.env.PLY2_DIST??'dist','index.html')).href)
  await click('新建需求')
  assert.equal(await page.locator('dialog select').count(),0)
  assert.equal(await page.locator('dialog textarea').count(),1)
  await brief.fill('https://example.org/issues/45?token=secret')
  assert.ok(await btn('创建需求').isEnabled())
  assert.equal(await page.locator('.projectOptions').getByText('文档').count(),0)
  await page.locator('#projectInput').fill('不存在的目录')
  await click('创建需求')
  await page.getByRole('alert').filter({hasText:'先添加本地 Git 仓库'}).waitFor()
  assert.equal((await saved()).requests.length,0)
  await page.locator('#projectInput').clear()
  await selectProject('网站');await selectProject('订单服务');await click('移除 网站');await selectProject('网站')
  assert.match(await page.locator('.linkedProject').first().innerText(),/订单服务.*主项目/s)
  await page.screenshot({path:'.cache/requirements-multi.png'})
  await click('创建需求')
  await page.getByText(/链接需要登录/).waitFor()
  assert.equal(await page.evaluate(()=>window.calls.some(x=>x.method==='ask')),false)
  assert.equal(await btn('重新生成方案').count(),0)
  assert.equal((await saved()).requests[0].gitFlow.mode,'default')
  await page.evaluate(()=>{window.canRead=true;window.blocked=true})
  await click('新建需求')
  await brief.fill('https://example.org/issues/45?token=secret')
  await selectProject('订单服务');await selectProject('网站')
  await page.getByLabel('独立分支',{exact:true}).check()
  await click('创建需求')
  await page.getByRole('alert').filter({hasText:'未提交'}).waitFor()
  assert.equal((await saved()).requests.length,1)
  await page.evaluate(()=>{window.blocked=false})
  await page.getByLabel('独立 Worktree').check()
  await page.getByLabel('完成开发后合并到默认分支').check()
  await page.screenshot({path:'.cache/git-worktree.png'})
  await click('创建需求')
  await page.waitForFunction(()=>JSON.parse(sessionStorage.workspace).requests[1]?.title==='订单导出')
  await page.waitForFunction(()=>window.calls.filter(c=>c.method==='write_plan_file').length===2)
  const calls=await page.evaluate(()=>window.calls)
  const asks=calls.filter(x=>x.method==='ask')
  assert.equal(asks.length,1)
  assert.deepEqual([asks[0].args.agent,asks[0].args.model],['Claude','sonnet'])
  assert.match(asks[0].args.prompt,/仅导出当前地区的订单/)
  assert.doesNotMatch(asks[0].args.prompt,/untrusted|token=secret/)
  const r=(await saved()).requests[1]
  assert.deepEqual(r.projects,['订单服务','网站'])
  assert.equal(r.gitFlow.mode,'worktree')
  assert.equal(r.gitFlow.merge,true)
  const prefix='D:/Ply2 Data/worktrees/'+r.gitFlow.id
  assert.deepEqual(r.projectRoots,[prefix+'/p1',prefix+'/p2'])
  assert.deepEqual(calls.filter(c=>c.method==='write_plan_file').map(c=>c.args),
    r.tasks.map(t=>({root:r.primaryRoot,path:'.ply2/requirements/'+r.id+'/'+t.files[0].path,
      text:t.files[0].text,expected:null,branch:r.gitFlow.workspaces[0].branch})))
  assert.deepEqual(asks[0].args.directories,{cwd:prefix+'/p1',related:[prefix+'/p2']})
  assert.ok(r.tasks.every(t=>!t.root&&t.project==='订单服务'))
  assert.doesNotMatch(r.tasks[0].files[0].text,/token=secret/)
  const markdown=page.locator('.markdown-body[contenteditable]')
  await markdown.getByText(/按地区导出订单/).waitFor()
  assert.equal(await btn('提交审查').count(),0)
  await page.locator('.ide-folder').filter({hasText:'src'}).first().click()
  await page.locator('.ide-file').filter({hasText:'app.ts'}).first().click()
  await page.locator('.cm-content').getByText('value').waitFor()
  await page.locator('.cm-content').press('End')
  await page.keyboard.type('!')
  await openRequestWorkspace(page,'订单导出')
  await click('完成开发并合并')
  await page.getByRole('alert').filter({hasText:'未保存'}).waitFor()
  await page.keyboard.press('Escape')
  await click('保存')
  await page.waitForFunction(()=>window.calls.some(c=>c.method==='write_project'))
  const write=await page.evaluate(()=>window.calls.find(c=>c.method==='write_project').args)
  assert.equal(write.root,r.primaryRoot)
  assert.equal(write.branch,r.gitFlow.workspaces[0].branch)
  await openRequestWorkspace(page,'订单导出')
  await page.evaluate(()=>{window.conflict=true})
  await click('完成开发并合并')
  await page.getByRole('alert').filter({hasText:'冲突'}).waitFor()
  assert.equal((await saved()).requests[1].gitFlow.completed,undefined)
  await page.evaluate(()=>{window.conflict=false})
  await click('完成开发并合并')
  await page.waitForFunction(()=>JSON.parse(sessionStorage.workspace).requests[1].gitFlow.completed==='merged')
  await page.keyboard.press('Escape')
  await click('新建会话')
  await input.fill('新建需求 延迟返回的草案')
  await input.press('Enter')
  assert.equal(await brief.inputValue(),'延迟返回的草案')
  await click('取消')
  assert.equal((await saved()).requests.length,2)
  await input.press('Enter')
  await selectProject('网站')
  await page.getByLabel('独立分支',{exact:true}).check()
  await click('创建需求')
  await page.waitForFunction(()=>window.reply)
  await click('正在运行的 Agent')
  await page.locator('.queue button').filter({hasText:'生成方案'}).click()
  assert.match(await page.locator('.chatHead').innerText(),/T1 产品方案设计/)
  assert.deepEqual(await page.locator('.project-root button.line span').allTextContents(),['网站'])
  await page.getByRole('tab',{name:'product.md',exact:true}).waitFor()
  await markdown.and(page.locator('[contenteditable=false]')).waitFor()
  await input.fill('保留会话草稿')
  await page.evaluate(()=>window.reply())
  await markdown.and(page.locator('[contenteditable=true]')).waitFor()
  assert.equal(await input.inputValue(),'保留会话草稿')
  await openRequestWorkspace(page,'订单导出（2）')
  await click('完成开发，不合并')
  await page.waitForFunction(()=>JSON.parse(sessionStorage.workspace).requests[2].gitFlow.completed==='kept')
  assert.equal(await page.evaluate(()=>window.calls.filter(c=>c.method==='finish_git_flow').at(-1).args.merge),false)
  await page.keyboard.press('Escape')
  await click('设置')
  await click('选择目录')
  assert.equal(await page.getByLabel('主工作目录',{exact:true}).inputValue(),'E:/工作目录')
  await click('取消')
  await click('设置')
  assert.equal(await page.getByLabel('主工作目录',{exact:true}).inputValue(),'D:/Ply2 Data')
  await click('选择目录')
  await page.screenshot({path:'.cache/storage-settings.png'})
  await click('保存设置')
  await page.reload()
  await click('设置')
  assert.equal(await page.getByLabel('主工作目录',{exact:true}).inputValue(),'E:/工作目录')
  await click('取消')
  assert.equal((await saved()).requests[1].gitFlow.completed,'merged')
  await click('新建需求')
  await brief.fill('不绑定项目')
  await click('创建需求')
  await page.waitForFunction(()=>JSON.parse(sessionStorage.workspace).requests.length===4&&!JSON.parse(sessionStorage.workspace).requests.at(-1).needsPlan)
  assert.deepEqual((await saved()).requests.at(-1).projects,[])
  assert.doesNotMatch(await markdown.innerText(),/undefined/)

  const accepted=await page.evaluate(()=>{
    const snapshot=JSON.parse(sessionStorage.workspace)
    const request=snapshot.requests[2]
    const task={id:3,name:'地区导出',project:'网站',deps:[],kind:'开发',phase:'开发',rev:1,files:[],view:'diff',tabs:[],talk:{agent:'Claude',model:'sonnet',draft:'',messages:[]}}
    delete request.gitFlow.completed
    request.gitFlow.merge=true
    request.gitFlow.autoMerge=true
    request.tasks.push(task)
    request.lastTaskId=task.id
    sessionStorage.workspace=JSON.stringify(snapshot)
    return {phase:'已验收',review:1,test:1,accepted:1}
  })
  await page.reload()
  await openRequestWorkspace(page,'订单导出（2）')
  assert.equal(await page.evaluate(()=>window.calls.some(call=>call.method==='auto_merge_git_flow')),false)
  await page.evaluate(status=>{
    const snapshot=JSON.parse(sessionStorage.workspace)
    const task=snapshot.requests[2].tasks.at(-1)
    Object.assign(task,status)
    const turn={id:'pending-test',at:Date.now(),text:'排队任务',options:{agent:'Claude',model:'sonnet',effort:'medium'}}
    task.talk.queue=[turn]
    task.talk.hold='中断'
    task.talk.interrupted={turn,index:0,started:Date.now(),scope:'["C:/web"]'}
    sessionStorage.workspace=JSON.stringify(snapshot)
  },accepted)
  await page.reload()
  await openRequestWorkspace(page,'订单导出（2）')
  assert.equal(await page.evaluate(()=>window.calls.some(call=>call.method==='auto_merge_git_flow')),false)
  await page.evaluate(()=>{
    const snapshot=JSON.parse(sessionStorage.workspace)
    const {talk}=snapshot.requests[2].tasks.at(-1)
    delete talk.queue
    delete talk.hold
    delete talk.interrupted
    delete snapshot.requests[2].gitFlow.autoMerge
    sessionStorage.workspace=JSON.stringify(snapshot)
    sessionStorage.autoMerge='dirty'
  })
  await page.reload()
  await openRequestWorkspace(page,'订单导出（2）')
  assert.equal(await page.evaluate(()=>window.calls.some(call=>call.method==='auto_merge_git_flow')),false)
  await click('启用验收后自动合并')
  await page.getByRole('alert').filter({hasText:'请提交需求分支的改动后重试'}).waitFor()
  assert.equal(await page.evaluate(()=>window.calls.filter(call=>call.method==='auto_merge_git_flow').length),1)
  await page.evaluate(()=>{sessionStorage.autoMerge='conflict'})
  await click('重试合并')
  await page.getByText('src/订单 导出.ts',{exact:true}).waitFor()
  await click('创建冲突处理任务')
  await page.waitForFunction(()=>window.calls.some(call=>call.method==='ask'&&call.args.prompt.includes('解决与默认分支的 Git 合并冲突')))
  const repair=await page.evaluate(()=>window.calls.find(call=>call.method==='ask'&&call.args.prompt.includes('解决与默认分支的 Git 合并冲突')).args)
  assert.equal(repair.directories.cwd,'C:/web')
  assert.match(repair.prompt,/ply2\/.+defaultBranch.*main.*src\/订单 导出\.ts/s)
  await page.waitForFunction(()=>{
    const task=JSON.parse(sessionStorage.workspace).requests[2].tasks.at(-1)
    return task.name==='处理合并冲突'&&task.phase!=='开发'&&!task.talk.active
  })
  assert.equal((await saved()).requests[2].gitFlow.completed,undefined)
  await page.evaluate(status=>{
    const snapshot=JSON.parse(sessionStorage.workspace)
    Object.assign(snapshot.requests[2].tasks.at(-1),status)
    sessionStorage.workspace=JSON.stringify(snapshot)
    sessionStorage.autoMerge='ready'
  },accepted)
  await page.reload()
  await page.waitForFunction(()=>JSON.parse(sessionStorage.workspace).requests[2].gitFlow.completed==='merged')
  assert.deepEqual(errors,[])
  console.log('PASS 可选项目、多项目顺序、链接、默认模型、Git 目录限制、三种开发方式、合并与保留、自动合并与冲突任务、工作树读写、方案调度、草稿隔离、主目录设置')
}finally{await browser.close()}
