import assert from 'node:assert/strict'
import {launchBrowser} from './diagnostics/evidence.mjs'
import {seed} from '../src/data/seed.ts'
import {newTask,request} from '../src/domain/workflow.ts'
import {openDesktop,savedWorkspace,workspaceKey} from './desktop-fixture.mjs'

const web='C:/fixtures/task-web',api='C:/fixtures/task-api'
const path='src/feature.ts',manual='config.json'
const w=seed(),r=request('跨项目变更', 'web')
const task=newTask(r,'实现跨项目变更','web',[],[])
r.projects=['web','api']
r.primaryRoot=web
r.projectRoots=[web,api]
r.selected=task.id
w.requests.push(r)
w.projects=[{name:'web',root:web},{name:'api',root:api}]

const browser=await launchBrowser()
try{
  const page=await browser.newPage({viewport:{width:1280,height:800}})
  page.setDefaultTimeout(5000)
  const errors=[]
  page.on('pageerror',error=>errors.push(error.message))
  await openDesktop(page)
  await page.evaluate(({key,w})=>sessionStorage.setItem(key,JSON.stringify(w)),{key:workspaceKey,w})
  await page.reload()
  await page.evaluate(({web,api,path,manual})=>{
    const bridge=window.__TAURI__.core
    const invoke=bridge.invoke
    const roots={[web]:{head:'12345678',files:[]},[api]:{head:'12345678',files:[]}}
    const change=(path,before,after)=>({path,before,after,beforeVersion:before,afterVersion:after,status:'modified',branch:'main'})
    roots[api].files.push(change(manual,'{}','{"enabled":true}'))
    let hashes=0
    bridge.invoke=async(method,args)=>{
      if(method==='snapshot_task_changes'){
        window.desktopCalls.push({method,args})
        const state=roots[args.root]
        return state.files.map(file=>({...file,root:args.root,head:state.head}))
      }
      if(method==='restore_task_checkpoint'){
        window.desktopCalls.push({method,args})
        if(window.rejectCheckpoint)throw Error('文件内容已变化')
        for(const file of args.files){
          const state=roots[file.root]
          const current=state.files.find(item=>item.path===file.path)
          if(!current||current.after!==file.expected.text)throw Error('文件内容已变化')
          Object.assign(current,{after:file.restore.text,afterVersion:file.restore.version})
        }
        return
      }
      if(method==='commit_task_changes'){
        window.desktopCalls.push({method,args})
        const state=roots[args.root]
        if(args.files.some(file=>file.head!==state.head))throw Error('Git HEAD 已改变')
        state.head='committed-'+(++hashes)
        state.files=state.files.filter(file=>!args.files.some(selected=>selected.path===file.path))
        return state.head
      }
      if(method==='ask'&&args.prompt.includes('行级反馈')){
        window.desktopCalls.push({method,args})
        roots[web].files=[change(path,'export const web = 0','export const web = 2')]
        return '已修复反馈。'
      }
      if(method==='ask'&&args.prompt.includes('第一次实现')){
        window.desktopCalls.push({method,args})
        roots[web].files.push(change(path,'export const web = 0','export const web = 1'))
        roots[api].files.push(change(path,'export const api = 0','export const api = 1'))
        return '两个项目已实现。'
      }
      return invoke(method,args)
    }
  },{web,api,path,manual})

  const button=(name,scope=page)=>scope.getByRole('button',{name,exact:true})
  const panel=page.getByRole('region',{name:'任务代码变更'})
  const panelButton=name=>button(name,panel)
  const compose=page.getByRole('textbox',{name:'输入消息'})
  const currentTask=async()=> (await savedWorkspace(page)).requests[0].tasks.find(item=>item.id===task.id)
  const calls=method=>page.evaluate(method=>window.desktopCalls.filter(call=>call.method===method).map(call=>call.args),method)
  const check=path=>panel.getByRole('checkbox',{name:new RegExp(path.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'))}).check()

  await compose.fill('第一次实现')
  await compose.press('Enter')
  await page.getByText('两个项目已实现。',{exact:true}).waitFor()
  await compose.fill('保留原有对话草稿')
  await button('任务变更').click()
  await panel.waitFor()
  assert.equal((await currentTask()).changes.length,2)
  assert.deepEqual(new Set((await currentTask()).changes.map(file=>file.root)),new Set([web,api]))

  const viewport=await panel.boundingBox()
  assert.ok(viewport.width>0&&viewport.height>200&&viewport.x+viewport.width<=1280&&viewport.y+viewport.height<=800)
  await panelButton('评论新第 1 行').click()
  await panel.getByRole('textbox',{name:'新第 1 行的评论'}).fill('请将返回值改为 2')
  await panelButton('添加评论').click()
  await panel.getByText('请将返回值改为 2',{exact:true}).waitFor()
  await panelButton('交给 Codex 修复').click()
  await page.getByText('已修复反馈。',{exact:true}).waitFor()
  assert.equal(await compose.inputValue(),'保留原有对话草稿')
  const asks=await calls('ask')
  assert.ok(asks.at(-1).prompt.includes('请将返回值改为 2'))
  assert.ok(asks.at(-1).prompt.includes('"path": "src/feature.ts"'))

  await panelButton('评论 1').click()
  const history=panel.getByLabel('评论记录')
  await history.getByText('历史版本',{exact:true}).waitFor()
  await history.getByText('已发送',{exact:true}).waitFor()
  await panelButton('标为已解决').click()
  await history.getByText('已解决',{exact:true}).waitFor()

  const beforeRestore=await currentTask()
  await panelButton('执行轮次 2').click()
  const rounds=panel.getByRole('combobox',{name:'选择执行轮次'})
  assert.equal(await rounds.getByRole('option').count(),2)
  await panel.getByLabel('文件差异 · '+path).getByText('export const web = 2',{exact:true}).waitFor()
  await page.evaluate(()=>{window.rejectCheckpoint=true})
  await panelButton('恢复至轮次开始前').click()
  await panel.getByRole('alert').getByText('文件内容已变化',{exact:true}).waitFor()
  assert.equal((await currentTask()).rev,beforeRestore.rev)
  await page.evaluate(()=>{window.rejectCheckpoint=false})
  await panelButton('恢复至轮次开始前').click()
  await panel.getByRole('status').getByText('已恢复 1 个文件至所选轮次开始前。',{exact:true}).waitFor()
  const restored=await currentTask()
  assert.equal(restored.rev,beforeRestore.rev+1)
  assert.equal(restored.changes.find(file=>file.root===web).after,'export const web = 1')
  assert.ok(restored.changeCheckpoints.at(-1).restoredAt)

  await panelButton('差异 2').click()
  await panelButton('评论新第 1 行').click()
  await panel.getByRole('textbox',{name:'新第 1 行的评论'}).fill('核对调用方')
  await panelButton('添加评论').click()

  await panelButton('添加项目变更').click()
  await check(manual)
  await panelButton('关联 1 个文件').click()
  await panel.getByText('已关联 1 个文件。',{exact:true}).waitFor()
  await panelButton('评论 2').click()
  await panel.getByText('版本已更新',{exact:true}).waitFor()
  assert.equal(await panelButton('交给 Codex 修复').count(),0)
  await panelButton('Git 提交').click()
  const webFiles=panel.getByRole('group',{name:'web',exact:true})
  const apiFiles=panel.getByRole('group',{name:'api',exact:true})
  await apiFiles.getByRole('checkbox',{name:path+' 修改',exact:true}).check()
  await panel.getByRole('textbox',{name:'提交信息'}).fill('实现 API 变更')
  await panelButton('提交 1 个文件').click()
  await panel.getByRole('region',{name:'提交记录'}).getByText('实现 API 变更',{exact:true}).waitFor()
  let commits=await calls('commit_task_changes')
  assert.deepEqual(commits.map(commit=>[commit.root,commit.files.map(file=>file.path)]),[[api,[path]]])
  assert.equal(await webFiles.getByRole('checkbox').isChecked(),false)

  await check(manual)
  await panel.getByRole('textbox',{name:'提交信息'}).fill('更新 API 配置')
  await panelButton('提交 1 个文件').click()
  await panel.getByRole('region',{name:'提交记录'}).getByText('更新 API 配置',{exact:true}).waitFor()
  commits=await calls('commit_task_changes')
  assert.equal(commits[1].files[0].head,'committed-1')
  assert.deepEqual(commits[1].files.map(file=>file.path),[manual])
  assert.equal((await currentTask()).changeCommits.length,2)
  assert.equal((await currentTask()).changes.find(file=>file.root===web).commit,undefined)

  await panelButton('关闭代码变更').click()
  await panel.waitFor({state:'hidden'})
  assert.equal(await compose.inputValue(),'保留原有对话草稿')
  await page.reload()
  await button('任务变更').click()
  await panelButton('评论 2').click()
  await panel.getByText('已解决',{exact:true}).waitFor()
  await panelButton('Git 提交').click()
  await panel.getByText('更新 API 配置',{exact:true}).waitFor()
  await panelButton('执行轮次 2').click()
  await panel.getByRole('option',{name:/已恢复/}).waitFor({state:'attached'})
  assert.deepEqual(errors,[])
  console.log('PASS 1280 × 800 任务差异、行级评论送修、轮次恢复与重载、跨项目归属和选文件分次提交')
}finally{await browser.close()}
