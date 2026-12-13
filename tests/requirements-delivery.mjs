import assert from 'node:assert/strict'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {launchBrowser} from './diagnostics/evidence.mjs'
import {seed} from '../src/data/seed.ts'
import {planFiles,requestPlanPath} from '../src/domain/planFiles.ts'
import {newTask,request} from '../src/domain/workflow.ts'
import {openRequestWorkspace} from './desktop-fixture.mjs'

const root='C:/fixtures/calc'
const id='ec4338d9-be73-4bba-b526-13f0d2f64f14'
const branch='ply2/'+id
const w=seed(), r=request('计算服务','calc')
const task=newTask(r,'实现加法','calc',[],[])
const base={root,head:'base',branch:'refs/heads/'+branch}
const accepted={...base,path:'sum.cjs',status:'modified',before:'return 0',after:'return a + b',
  beforeVersion:'100644:base',afterVersion:'100644:expected:expected',binary:false}
task.changes=[{...accepted,base:accepted.before,baseVersion:accepted.beforeVersion}]
task.review=task.test=task.accepted=task.rev
task.phase='已验收'
r.selected=task.id
r.id=id
r.autoDeliver=true
r.projects=['calc']
r.primaryRoot=root
r.projectRoots=[root]
r.gitFlow={id,mode:'branch',merge:true,autoMerge:true,workspaces:[{projectRoot:root,workspaceRoot:root,
  mode:'branch',branch,projectId:'p1',defaultBranch:'main'}]}
r.tasks[0].files[0].text='# 产品方案'
r.tasks[1].files[0].text='# 技术方案'
const plans=Object.values(planFiles).map((path,index)=>({...base,path:requestPlanPath(r,path).path,status:'added',binary:false,
  before:'',beforeVersion:'',after:r.tasks[index].files[0].text,afterVersion:`100644:plan${index}:plan${index}`}))
w.requests=[r]
w.projects=[{name:'calc',root}]

const browser=await launchBrowser()
try{
  for(const scenario of ['归档前等待','提交并合并','保留无关文件','拒绝已过期的验收','重试时拒绝外部提交']){
    const page=await browser.newPage({viewport:{width:1280,height:800}})
    const initial=structuredClone(w)
    initial.requests[0].flow.current=scenario==='归档前等待'?'archive':null
    const files=[accepted,...plans]
    if(scenario==='保留无关文件')files.push({...accepted,path:'user.txt',after:'我的草稿'})
    if(scenario==='拒绝已过期的验收')files[0]={...accepted,after:'return a - b',afterVersion:'100644:unexpected:unexpected'}
    await page.addInitScript(({initial,files,root,branch,scenario})=>{
      sessionStorage.workspace??=JSON.stringify(initial)
      sessionStorage.head??='base'
      window.actions=[]
      window.__TAURI__={core:{invoke:async(method,args)=>{
        if(method==='load')return {revision:Number(sessionStorage.revision??0),data:sessionStorage.workspace}
        if(method==='save'){
          sessionStorage.workspace=args.data
          sessionStorage.revision=String(args.expected+1)
          return args.expected+1
        }
        if(method==='list_project')return {name:'calc',root,branch,head:sessionStorage.head,
          paths:files.map(file=>file.path),truncated:false,changes:[]}
        if(method==='read_plan_file'){
          const match=files.find(file=>file.path===args.path)
          return match&&{path:match.path,text:match.after,base:match.before,head:sessionStorage.head,branch}
        }
        if(method==='snapshot_task_changes')return sessionStorage.head==='base'?files:[]
        if(method==='commit_task_changes'){
          window.actions.push({method,args})
          sessionStorage.head='delivered'
          return sessionStorage.head
        }
        if(method==='auto_merge_git_flow'){
          window.actions.push({method,args,stored:JSON.parse(sessionStorage.workspace).requests[0].tasks[2].changes})
          if(scenario==='重试时拒绝外部提交')sessionStorage.head='external'
          if(args.expectedHeads[0]!==sessionStorage.head)throw Error('Git 分支版本已变化')
          return {status:'merged'}
        }
        if(method==='finish_git_flow'){window.actions.push({method,args});return}
        if(method==='verify_git_flow')return
        if(method==='agent_availability')return {Codex:true,Claude:false}
        if(method==='load_extensions')return {revision:0,config:{skills:[],servers:[]}}
        if(method==='storage_info')return ['C:/test/ply2','C:/test/ply2',null]
        if(method==='ask')return JSON.stringify({message:'正在核对归档条件'})
        throw Error(method)
      }}}
    },{initial,files,root,branch,scenario})
    await page.goto(pathToFileURL(resolve(process.env.PLY2_DIST??'dist','index.html')).href)
    const name=page.getByTitle(r.title,{exact:true}).first()
    await name.waitFor()
    if(scenario==='归档前等待'){
      await page.waitForFunction(()=>JSON.parse(sessionStorage.workspace).requests[0].flow.current==='archive')
      const workspace=await openRequestWorkspace(page,r.title)
      assert.equal(await workspace.getByRole('button',{name:'完成开发并合并'}).isDisabled(),true)
      assert.deepEqual(await page.evaluate(()=>window.actions),[])
      await workspace.getByRole('checkbox',{name:/自动合并到默认分支/}).uncheck()
      await workspace.getByRole('button',{name:'完成开发，不合并'}).click()
      await page.waitForFunction(()=>JSON.parse(sessionStorage.workspace).requests[0].gitFlow.completed==='kept')
      assert.deepEqual(await page.evaluate(()=>window.actions.map(({method,args})=>[method,args.merge])),[['finish_git_flow',false]])
    }else if(scenario==='提交并合并'){
      await page.waitForFunction(()=>JSON.parse(sessionStorage.workspace).requests[0].gitFlow.completed==='merged')
      const [commit,merge]=await page.evaluate(()=>window.actions)
      assert.equal(commit.method,'commit_task_changes')
      assert.equal(commit.args.delivery,true)
      assert.deepEqual(commit.args.files.map(file=>file.path),files.map(file=>file.path))
      assert.equal(merge.method,'auto_merge_git_flow')
      assert.deepEqual(merge.args.expectedHeads,['delivered'])
      assert.equal(merge.stored[0].commit,'delivered')
      await page.reload()
      await name.waitFor()
      assert.deepEqual(await page.evaluate(()=>window.actions),[])
    }else if(scenario==='重试时拒绝外部提交'){
      await page.waitForFunction(()=>JSON.parse(sessionStorage.workspace).requests[0].gitFlow.mergeError==='Git 分支版本已变化')
      await page.reload()
      const workspace=await openRequestWorkspace(page,r.title)
      await workspace.getByRole('button',{name:'重试合并'}).click()
      await page.waitForFunction(()=>JSON.parse(sessionStorage.workspace).requests[0].gitFlow.mergeError?.includes('出现新的 Git 提交'))
      const flow=await page.evaluate(()=>JSON.parse(sessionStorage.workspace).requests[0].gitFlow)
      assert.equal(flow.deliveryHeads[root],'delivered')
      assert.equal(flow.completed,undefined)
      assert.deepEqual(await page.evaluate(()=>window.actions),[])
    }else{
      const failure=await page.waitForFunction(()=>JSON.parse(sessionStorage.workspace).requests[0].gitFlow.mergeError)
      assert.match(await failure.jsonValue(),scenario==='保留无关文件'?/user.txt 不属于/:/sum.cjs 包含与已验收版本不一致/)
      assert.deepEqual(await page.evaluate(()=>window.actions),[])
    }
    await page.close()
  }
  console.log('PASS 归档后自动提交并记录 SHA，重载无重复提交，保留无关文件，重试拒绝外部提交')
}finally{await browser.close()}
