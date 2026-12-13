import assert from 'node:assert/strict'
import {seed} from '../src/data/seed.ts'
import {openDesktop,savedWorkspace,workspaceKey} from './desktop-fixture.mjs'
import {launchBrowser} from './diagnostics/evidence.mjs'

const browser=await launchBrowser()
const page=await browser.newPage({viewport:{width:1280,height:800}})
page.setDefaultTimeout(5000)
const errors=[]
page.on('pageerror',error=>errors.push(error.message))
const input=page.getByLabel('输入消息')
const button=name=>page.getByRole('button',{name,exact:true})
const send=async text=>{await input.fill(text);await input.press('Enter')}
const catalog=[{name:'订单',root:'C:/old/orders'},{name:'订单',root:'C:/app/orders'},{name:'笔记',root:'C:/notes',folder:true}]
try{
  await page.addInitScript(({key,workspace})=>{
    if(!sessionStorage.getItem(key))sessionStorage.setItem(key,JSON.stringify(workspace))
  },{key:workspaceKey,workspace:{...seed(),projects:catalog}})
  await openDesktop(page)
  await page.evaluate(()=>{
    const bridge=window.__TAURI__.core,original=bridge.invoke
    window.calls=[]
    bridge.Channel=class {}
    bridge.invoke=async(method,args)=>{
      if(method!=='ask')return original(method,args)
      window.calls.push(args)
      args.events.onmessage({type:'ready'})
      args.events.onmessage({type:'session',id:'temporary'})
      switch(window.calls.length){
        case 1:return '可以先聊业务流程。'
        case 2:return '{"ply2":"list_projects"}'
        case 3:return new Promise(resolve=>{window.complete=resolve})
        default:return '已使用新目录'
      }
    }
  })
  await button('新建会话').click()
  await send('先讨论订单')
  await page.getByText('可以先聊业务流程。',{exact:true}).waitFor()
  await send('看一下 app 里的订单项目')
  await page.waitForFunction(()=>window.complete)
  const calls=await page.evaluate(()=>window.calls)
  assert.equal(calls[0].directories,undefined)
  assert.match(calls[1].prompt,/list_projects/)
  assert.doesNotMatch(calls[1].prompt,/C:\/app/)
  assert.match(calls[2].prompt,/C:\/app\/orders/)
  assert.doesNotMatch(calls[2].prompt,/C:\/notes/)
  await button('新建会话').click()
  await input.fill('另一个会话的草稿')
  await page.evaluate(()=>window.complete(JSON.stringify({ply2:'link_projects',ids:[2],text:'这份订单代码在 app 项目下。'})))
  await page.waitForFunction(key=>JSON.parse(sessionStorage.getItem(key)).chats[1].messages.length===4,workspaceKey)
  assert.equal(await button('关联项目 订单').count(),0)
  await page.reload()
  await button('先讨论订单').click()
  await page.getByText('C:/app/orders',{exact:true}).first().waitFor()
  assert.equal(await page.locator('.work').count(),0)
  assert.equal(await page.getByRole('log').getByText(/list_projects|link_projects/).count(),0)
  await button('关联项目 订单').click()
  await page.locator('.work').waitFor()
  await page.waitForFunction(key=>JSON.parse(sessionStorage.getItem(key)).chats[1].projects?.length===1,workspaceKey)
  await page.reload()
  const {chats}=await savedWorkspace(page)
  assert.equal(chats[0].draft,'另一个会话的草稿')
  assert.equal(chats[0].projects,undefined)
  assert.deepEqual(chats[1].projects,[catalog[1]])
  await send('接着核对')
  await page.waitForFunction(()=>window.desktopCalls.some(c=>c.method==='ask'))
  const ask=await page.evaluate(()=>window.desktopCalls.find(c=>c.method==='ask').args)
  assert.deepEqual(ask.directories,{cwd:catalog[1].root})
  assert.equal(ask.sessionId,'')
  assert.match(ask.prompt,/先讨论订单/)
  assert.match(ask.prompt,/接着核对/)
  assert.deepEqual(errors,[])
  console.log('PASS 会话内项目查询、同名候选、切换会话与重载、点击关联后使用新目录并保留上下文')
}finally{await browser.close()}
