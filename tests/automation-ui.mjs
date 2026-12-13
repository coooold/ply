import assert from 'node:assert/strict'
import {launchBrowser} from './diagnostics/evidence.mjs'
import {seed} from '../src/data/seed.ts'
import {newTask,request} from '../src/domain/workflow.ts'
import {openDesktop,savedWorkspace,workspaceKey} from './desktop-fixture.mjs'

const w=seed(),r=request('计算服务','api'),root='C:/fixtures/calc'
const task=newTask(r,'实现加法','api',[],[])
const pageTask=newTask(r,'展示计算结果','web',[],[])
r.projects=['api','web']
r.primaryRoot=root
r.projectRoots=[root,'C:/fixtures/web']
r.selected=task.id
task.scopedProject=true
pageTask.scopedProject=true
w.requests.push(r)
w.projects=r.projects.map((name,i)=>({name,root:r.projectRoots[i]}))
const browser=await launchBrowser()
const page=await browser.newPage({viewport:{width:1280,height:800}})
page.setDefaultTimeout(7000)
const button=name=>page.getByRole('button',{name,exact:true})
const errors=[]
page.on('pageerror',e=>errors.push(e.message))
try{
  await openDesktop(page)
  await page.evaluate(({key,w})=>sessionStorage.setItem(key,JSON.stringify(w)),{key:workspaceKey,w})
  await page.reload()
  await button('需求设置与交付报告').click()
  const panel=page.getByRole('dialog',{name:'需求设置与交付报告'})
  await panel.getByLabel('代码审查').selectOption('Claude')
  await button('项目知识').click()
  await panel.getByLabel('api',{exact:true}).fill('统一使用整数分')
  await button('接口与影响').click()
  await panel.getByLabel('接口名称').fill('POST /sum')
  await panel.getByLabel('接口约定').fill('返回 sum 字段')
  await panel.getByRole('checkbox',{name:/展示计算结果/}).check()
  await button('确认接口修订').click()
  await panel.getByText('接口约定已保存').waitFor()
  await button('保存流程与知识').click()
  await page.evaluate(()=>{
    const core=window.__TAURI__.core,invoke=core.invoke
    let round=0
    window.log=[]
    core.Channel=class{}
    core.invoke=async(method,args)=>{
      if(method==='snapshot_task_changes')return round?[{root:args.root,head:'base',path:'sum.ts',branch:'main',
        status:'modified',before:'return 0',after:'return '+round,afterVersion:String(round)}]:[]
      if(method==='ask'){
        args.events.onmessage({type:'ready'})
        args.events.onmessage({type:'session',id:args.agent==='Claude'?'review-id':'developer-id'})
        window.log.push({agent:args.agent,session:args.sessionId,prompt:args.prompt})
        if(args.agent==='Claude')return JSON.stringify({passed:round>1,summary:round===1?'sum.ts 第 1 行缺少加数':'加法已正确'})
        round++
        return '已修改 sum.ts'
      }
      if(method==='run_auto_tests'){
        window.log.push({agent:'本地',roots:args.roots})
        return {runner:'npm test',output:round===3?'2 tests passed':'sum(-1,2) expected 1',passed:round===3}
      }
      return invoke(method,args)
    }
  })
  await button('执行任务').click()
  await button('确认验收').waitFor()
  const calls=await page.evaluate(()=>window.log)
  assert.deepEqual(calls.map(c=>c.agent),['Codex','Claude','Codex','Claude','本地','Codex','Claude','本地'])
  assert.deepEqual(calls[4].roots,[root])
  assert.match(calls[0].prompt,/整数分/)
  assert.match(calls[1].prompt,/返回 sum 字段/)
  assert.match(calls[1].prompt,/return 1/)
  assert.match(calls[2].prompt,/缺少加数/)
  assert.match(calls[5].prompt,/expected 1/)
  assert.equal(calls[2].session,'developer-id')
  assert.equal(calls[3].session,'')
  await page.screenshot({path:'.cache/automation-ready.png'})
  await button('确认验收').click()
  await page.waitForFunction(key=>JSON.parse(sessionStorage.getItem(key)).requests[0].tasks[2].phase==='已验收',workspaceKey)
  await page.reload()
  await button('需求设置与交付报告').click()
  await button('交付报告').click()
  await panel.getByText('完整记录',{exact:true}).click()
  assert.match(await panel.innerText(),/2 tests passed/)
  const data=await savedWorkspace(page)
  const latest=data.requests[0].tasks[2]
  assert.equal(latest.rev,latest.accepted)
  assert.equal(latest.rev,latest.review)
  assert.equal(latest.rev,latest.test)
  assert.equal(latest.qualityLog.length,7)
  assert.equal(latest.changeCheckpoints.length,3)
  assert.deepEqual(data.requests[0].tasks[3].deps,[task.id])
  assert.deepEqual(errors,[])
  console.log('PASS 独立审查、两轮自动修复、真实测试接口、接口依赖与知识、检查点、验收报告和恢复')
}catch(e){
  console.log(await page.evaluate(()=>window.log?.map(c=>[c.agent,c.session])),errors,(await page.locator('body').innerText()).slice(-800))
  throw e
}finally{await browser.close()}
