import assert from 'node:assert/strict'
import {launchBrowser} from './diagnostics/evidence.mjs'
import {openDesktop,associateChatProject,waitForPlans,savedWorkspace,workspaceKey} from './desktop-fixture.mjs'

const browser=await launchBrowser()
const p=await browser.newPage({viewport:{width:1280,height:800}})
p.setDefaultTimeout(6000)
const btn=(name,scope=p)=>scope.getByRole('button',{name,exact:true})
const task=id=>p.locator('.sidebar-task[data-task="'+id+'"]')
const input=p.getByLabel('输入消息')
const inbox=p.locator('.sidebar-inbox .todo')
const errors=[]
p.on('pageerror',e=>errors.push(e.message))
async function create(name,project,dep){
  await btn('新建任务').click()
  const dialog=p.getByRole('dialog',{name:'新建任务'})
  await dialog.getByLabel('任务名称').fill(name)
  await dialog.getByRole('radio',{name:project,exact:true}).check()
  if(dep)await dialog.getByRole('checkbox',{name:new RegExp('^T'+dep+' ')}).check()
  await btn('创建任务',dialog).click()
}
async function intercept(){
  await p.evaluate(()=>{
    const core=window.__TAURI__.core,invoke=core.invoke
    window.calls=[]
    core.Channel=class{}
    core.invoke=async(method,args)=>{
      if(method==='snapshot_task_changes')return []
      if(method!=='ask')return invoke(method,args)
      const {events,sessionId,prompt,directories}=args
      events.onmessage({type:'ready'})
      events.onmessage({type:'session',id:sessionId||'session-'+directories.cwd.split('/').at(-1)})
      return new Promise(resolve=>window.calls.push({resolve,prompt,sessionId,directories,events}))
    }
  })
}
const count=n=>p.waitForFunction(n=>window.calls.length===n,n)
const reply=(i,text)=>p.evaluate(([i,text])=>window.calls[i].resolve(text),[i,text])
const waitSaved=fn=>p.waitForFunction(({key,code})=>Function('w','return '+code)(JSON.parse(sessionStorage.getItem(key))),{key:workspaceKey,code:fn})
try{
  await openDesktop(p)
  await btn('新建会话').click()
  const api=await associateChatProject(p,'api')
  const web=await associateChatProject(p,'web')
  await btn('新建需求').click()
  await p.getByLabel('需求内容或链接').fill('订单月报')
  await btn('创建需求').click()
  await waitForPlans(p)
  await create('导出接口','api')
  await create('导出页面','web',3)
  await create('首页样式','web')
  await intercept()
  await p.locator('.sidebar-request-header .req').click({button:'right'})
  await p.getByRole('menuitem',{name:'按依赖执行'}).click()
  await count(2)
  assert.deepEqual(await p.evaluate(()=>window.calls.map(c=>c.directories.cwd).sort()),[api,web].sort())
  await task(4).click()
  await p.getByText('等待 T3 验收',{exact:true}).waitFor()
  await p.screenshot({path:'.cache/dependency-run.png'})
  await reply(1,'首页已更新')
  await reply(0,'接口已验证')
  await waitSaved('w.requests[0].tasks[2].phase==="审查" && !w.requests[0].tasks[2].talk.active')
  await inbox.filter({hasText:'导出接口'}).click()
  await btn('审查通过').click()
  await btn('登记测试').click()
  await p.getByLabel('测试证据').fill('已验证筛选条件及空结果，均符合预期')
  await btn('测试通过').click()
  await inbox.filter({hasText:'待验收'}).waitFor()
  assert.equal(await p.evaluate(()=>window.calls.length),2)
  await btn('确认验收').click()
  await count(3)
  assert.match(await p.evaluate(()=>window.calls[2].prompt),/接口已验证/)
  assert.equal(await p.evaluate(()=>window.calls[2].directories.cwd),web)
  await task(4).click()
  await input.fill('追加核对空数据')
  await input.press('Enter')
  await waitSaved('w.requests[0].tasks[3].talk.queue.length===1 && w.requests[0].tasks[3].talk.nativeSession?.id')
  await p.reload()
  await intercept()
  await inbox.filter({hasText:'执行中断'}).click()
  await btn('继续执行').click()
  await count(1)
  assert.equal(await p.evaluate(()=>window.calls[0].sessionId),'session-web')
  assert.match(await p.evaluate(()=>window.calls[0].prompt),/上次执行中断/)
  await reply(0,'恢复完成')
  await count(2)
  assert.match(await p.evaluate(()=>window.calls[1].prompt),/追加核对空数据/)
  await reply(1,'空数据已验证')
  await waitSaved('!w.requests[0].tasks[3].talk.active')
  const w=await savedWorkspace(p)
  assert.equal(w.requests[0].tasks[3].talk.hold,undefined)
  assert.equal(w.requests[0].tasks[3].talk.queue.length,0)
  assert.equal(w.requests[0].tasks[2].phase,'已验收')
  assert.deepEqual(errors,[])
  console.log('PASS 多项目依赖调度、审查测试验收、统一收件箱、原生会话标识与中断队列恢复')
} catch(error){
  console.log((await p.locator('body').innerText()).slice(0,900),errors)
  throw error
} finally {await browser.close()}
