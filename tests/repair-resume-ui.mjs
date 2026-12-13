import assert from 'node:assert/strict'
import {launchBrowser} from './diagnostics/evidence.mjs'
import {seed} from '../src/data/seed.ts'
import {newTask,request} from '../src/domain/workflow.ts'
import {openDesktop,savedWorkspace,workspaceKey} from './desktop-fixture.mjs'

const w=seed(),r=request('计算服务','api'),root='C:/fixtures/calc'
const task=newTask(r,'实现加法','api',[],[])
r.primaryRoot=root
r.projectRoots=[root]
r.selected=task.id
w.requests.push(r)
w.projects=[{name:'api',root}]
const browser=await launchBrowser()
const page=await browser.newPage({viewport:{width:1280,height:800}})
page.setDefaultTimeout(7000)
const button=name=>page.getByRole('button',{name,exact:true})
const current=async()=>(await savedWorkspace(page)).requests[0].tasks.find(t=>t.id===task.id)

async function mockAgent(){
  await page.evaluate(()=>{
    const core=window.__TAURI__.core,invoke=core.invoke
    const version=()=>Number(sessionStorage.getItem('repair.version'))
    core.Channel=class{}
    core.invoke=async(method,args)=>{
      if(method==='snapshot_task_changes')return version()?[{root:args.root,head:'base',path:'sum.ts',branch:'main',
        status:'modified',before:'return 0',after:'return '+version(),afterVersion:String(version())}]:[]
      if(method==='ask'){
        args.events.onmessage({type:'ready'})
        const calls=JSON.parse(sessionStorage.getItem('repair.calls')??'[]')
        calls.push(args.prompt)
        sessionStorage.setItem('repair.calls',JSON.stringify(calls))
        if(calls.length===2)return JSON.stringify({passed:false,summary:'sum.ts 第 1 行缺少加数'})
        if(calls.length===5)return JSON.stringify({passed:true,summary:'加法已正确'})
        sessionStorage.setItem('repair.version',String(version()+1))
        if(calls.length===3)throw Error('模拟修复写入后 CLI 中断')
        return '已修改 sum.ts'
      }
      if(method==='run_auto_tests')return {runner:'npm test',output:'2 tests passed',passed:true}
      return invoke(method,args)
    }
  })
}

try{
  await openDesktop(page)
  await page.evaluate(({key,w})=>sessionStorage.setItem(key,JSON.stringify(w)),{key:workspaceKey,w})
  await page.reload()
  await mockAgent()
  await button('执行任务').click()
  await button('继续执行').waitFor()
  const interrupted=await current()
  await page.reload()
  await mockAgent()
  await button('继续执行').click()
  await button('确认验收').waitFor()
  const calls=await page.evaluate(()=>JSON.parse(sessionStorage.getItem('repair.calls')))
  assert.equal(interrupted.talk.interrupted.turn.quality.rev,interrupted.rev)
  assert.equal(interrupted.talk.interrupted.turn.quality.attempt,1)
  assert.equal(calls.length,5)
  assert.match(calls[3],/上次执行中断/)
  assert.match(calls[3],/缺少加数/)
  const latest=await current()
  assert.ok(latest.rev>interrupted.rev)
  assert.equal(latest.review,latest.rev)
  assert.equal(latest.test,latest.rev)
  assert.equal(latest.talk.interrupted,undefined)
  assert.equal(latest.changeCheckpoints.length,3)
  console.log('PASS 自动修复写入后中断，重启后继续同一次修复，并重新审查和测试')
}finally{await browser.close()}
