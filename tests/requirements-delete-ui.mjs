import assert from 'node:assert/strict'
import {seed} from '../src/data/seed.ts'
import {request,thread} from '../src/domain/workflow.ts'
import {openDesktop,savedWorkspace,workspaceKey} from './desktop-fixture.mjs'
import {launchBrowser} from './diagnostics/evidence.mjs'

const browser=await launchBrowser()
const page=await browser.newPage({viewport:{width:1280,height:800}})
page.setDefaultTimeout(5000)
const row=title=>page.locator('.sidebar-request-header .req').and(page.getByTitle(title,{exact:true}))
const dialog=page.getByRole('dialog',{name:'删除需求',exact:true})
const confirm=dialog.getByRole('button',{name:'删除需求',exact:true})
const deleteCalls=()=>page.evaluate(()=>window.desktopCalls.filter(call=>call.method==='delete_requirement').map(call=>call.args))
const errors=[]
page.on('pageerror',error=>errors.push(error.message))

async function openDelete(title){
  await row(title).click({button:'right'})
  const menu=page.getByRole('menu',{name:title,exact:true})
  await menu.getByRole('menuitem',{name:'删除需求',exact:true}).click()
  await dialog.waitFor()
}

async function installDeleteBridge(){
  await page.evaluate(()=>{
    const bridge=window.__TAURI__.core,invoke=bridge.invoke
    bridge.Channel=class {}
    bridge.invoke=async(method,args)=>{
      if(method==='ask'){
        window.desktopCalls.push({method,args:{runId:args.runId}})
        args.events.onmessage({type:'ready'})
        return new Promise(resolve=>{window.finishAsk=resolve})
      }
      if(method==='cancel_ask'){
        window.desktopCalls.push({method,args})
        return
      }
      if(method!=='delete_requirement')return invoke(method,args)
      window.desktopCalls.push({method,args})
      if(window.failDelete)throw Error('模拟需求清理失败')
      return new Promise(resolve=>{window.finishDelete=resolve})
    }
  })
}

try{
  const workspace=seed()
  const keep=request('保留需求','')
  const remove=request('待删除需求','')
  const active=request('当前需求','')
  const originalIds=[remove.id,keep.id,active.id]
  workspace.requests=[remove,keep,active]
  workspace.active=2
  workspace.chats=[{...thread(),title:'独立会话草案',draft:'保留草案'}]
  await page.addInitScript(({key,workspace})=>{
    if(!sessionStorage.getItem(key))sessionStorage.setItem(key,JSON.stringify(workspace))
  },{key:workspaceKey,workspace})
  await openDesktop(page)
  await installDeleteBridge()

  await openDelete(remove.title)
  const warning=await dialog.innerText()
  assert.ok(warning.includes(remove.title))
  assert.match(warning,/worktree/i)
  assert.match(warning,/会话/)
  assert.match(warning,/分支/)
  await dialog.getByRole('button',{name:'取消',exact:true}).click()
  await dialog.waitFor({state:'hidden'})
  assert.deepEqual(await deleteCalls(),[])
  assert.ok(await row(remove.title).isVisible())

  await page.evaluate(()=>{window.failDelete=true})
  await openDelete(remove.title)
  await confirm.click()
  await page.getByText(/模拟需求清理失败/).waitFor()
  assert.deepEqual(await deleteCalls(),[{requestId:remove.id}])
  assert.deepEqual((await savedWorkspace(page)).requests.map(item=>item.id),originalIds)

  await page.evaluate(()=>{window.failDelete=false})
  if(!await dialog.isVisible())await openDelete(remove.title)
  await confirm.click()
  await page.waitForFunction(()=>window.finishDelete)
  assert.deepEqual((await savedWorkspace(page)).requests.map(item=>item.id),originalIds)
  await page.evaluate(()=>window.finishDelete([]))
  await dialog.waitFor({state:'hidden'})
  await row(remove.title).waitFor({state:'detached'})
  await row(active.title).and(page.locator('.current-request')).waitFor()
  assert.deepEqual(await deleteCalls(),[{requestId:remove.id},{requestId:remove.id}])
  await page.waitForFunction(key=>JSON.parse(sessionStorage.getItem(key)).requests.length===2,workspaceKey)

  const message=page.getByRole('textbox',{name:'输入消息',exact:true})
  await message.fill('检查需求进展')
  await message.press('Enter')
  await page.waitForFunction(()=>window.finishAsk)
  await page.evaluate(()=>{delete window.finishDelete})
  await openDelete(active.title)
  await confirm.click()
  await page.waitForFunction(()=>window.desktopCalls.some(call=>call.method==='cancel_ask'))
  const [asked,stoppedRun]=await page.evaluate(()=>window.desktopCalls.filter(call=>['ask','cancel_ask'].includes(call.method)))
  assert.ok(asked.args.runId)
  assert.deepEqual(stoppedRun,{method:'cancel_ask',args:{runId:asked.args.runId}})
  assert.deepEqual(await deleteCalls(),[{requestId:remove.id},{requestId:remove.id}])

  await page.evaluate(()=>window.finishAsk({result:{Err:'已停止生成'},events:[]}))
  await page.waitForFunction(()=>window.finishDelete)
  const stopped=(await savedWorkspace(page)).requests.find(item=>item.id===active.id).tasks[0].talk
  assert.equal(stopped.messages.find(item=>item.text==='检查需求进展').trace.outcome,'stopped')
  await page.evaluate(()=>window.finishDelete([]))
  await row(active.title).waitFor({state:'detached'})
  await row(keep.title).and(page.locator('.current-request')).waitFor()
  assert.deepEqual(await deleteCalls(),[{requestId:remove.id},{requestId:remove.id},{requestId:active.id}])
  await page.waitForFunction(key=>JSON.parse(sessionStorage.getItem(key)).requests.length===1,workspaceKey)

  await page.reload()
  await row(keep.title).and(page.locator('.current-request')).waitFor()
  assert.equal(await row(remove.title).or(row(active.title)).count(),0)
  const restored=await savedWorkspace(page)
  assert.deepEqual(restored.requests.map(item=>item.id),[keep.id])
  assert.equal(restored.requests[restored.active].id,keep.id)
  assert.equal(restored.chats[0].draft,'保留草案')

  await installDeleteBridge()
  await openDelete(keep.title)
  await confirm.click()
  await page.waitForFunction(()=>window.finishDelete)
  assert.deepEqual(await deleteCalls(),[{requestId:keep.id}])
  await page.evaluate(()=>window.finishDelete([]))
  await page.getByRole('button',{name:'开始对话',exact:true}).waitFor()
  await page.waitForFunction(key=>JSON.parse(sessionStorage.getItem(key)).requests.length===0,workspaceKey)
  await page.reload()
  await page.getByRole('button',{name:'开始对话',exact:true}).waitFor()
  assert.equal(await page.locator('.sidebar-request').count(),0)
  assert.equal((await savedWorkspace(page)).chats[0].draft,'保留草案')
  assert.deepEqual(errors,[])
  console.log('PASS 删除需求警告、取消、失败重试、停止会话、空需求列表与重载')
}finally{await browser.close()}
