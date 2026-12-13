import assert from 'node:assert/strict'
import {seed} from '../src/data/seed.ts'
import {thread} from '../src/domain/workflow.ts'
import {openDesktop,projectFilesKey,savedWorkspace,workspaceKey} from './desktop-fixture.mjs'
import {launchBrowser} from './diagnostics/evidence.mjs'

const browser=await launchBrowser()
const page=await browser.newPage({viewport:{width:1280,height:800}})
page.setDefaultTimeout(5000)
const sidebar=page.getByRole('complementary',{name:'会话、需求与任务'})
const row=title=>sidebar.locator('.sidebar-chat-row .line').and(page.getByTitle(title,{exact:true}))
const dialog=page.getByRole('dialog',{name:'删除会话',exact:true})
const confirm=dialog.getByRole('button',{name:'删除会话',exact:true})
const errors=[]
page.on('pageerror',error=>errors.push(error.message))

async function openDelete(title){
  await row(title).click({button:'right'})
  await page.getByRole('menu',{name:title,exact:true}).getByRole('menuitem',{name:'删除会话',exact:true}).click()
  await dialog.waitFor()
}

async function waitForChatCount(count){
  await page.waitForFunction(({key,count})=>JSON.parse(sessionStorage.getItem(key)).chats.length===count,
    {key:workspaceKey,count})
}

try{
  const project={name:'工作区项目',root:'C:/sample/keep'}
  const projectFile={root:project.root,path:'README.md',text:'本地改动',base:'原内容',branch:'main',head:'12345678'}
  const workspace=seed()
  workspace.requests=[]
  workspace.projects=[project]
  workspace.chats=[
    {...thread(),title:'旧会话',draft:'待删除草稿'},
    {...thread(),title:'当前会话',draft:'保留草稿'},
    {...thread(),title:'运行会话',projects:[project]}
  ]
  workspace.chat=1
  await page.addInitScript(({key,workspace,filesKey,projectFile})=>{
    if(!sessionStorage.getItem(key))sessionStorage.setItem(key,JSON.stringify(workspace))
    if(!sessionStorage.getItem(filesKey))sessionStorage.setItem(filesKey,JSON.stringify([projectFile]))
  },{key:workspaceKey,workspace,filesKey:projectFilesKey,projectFile})
  await openDesktop(page)

  const input=page.getByRole('textbox',{name:'输入消息',exact:true})
  await input.waitFor()
  assert.equal(await sidebar.getByRole('button',{name:'返回工作区',exact:true}).count(),0)
  await openDelete('旧会话')
  assert.match(await dialog.innerText(),/旧会话/)
  await dialog.getByRole('button',{name:'取消',exact:true}).click()
  await dialog.waitFor({state:'hidden'})
  assert.equal((await savedWorkspace(page)).chats[0].draft,'待删除草稿')
  await openDelete('旧会话')
  await confirm.click()
  await row('旧会话').waitFor({state:'detached'})
  await row('当前会话').and(page.locator('[aria-current="true"]')).waitFor()
  await waitForChatCount(2)
  assert.equal((await savedWorkspace(page)).chat,0)
  assert.equal(await input.inputValue(),'保留草稿')

  await openDelete('当前会话')
  await confirm.click()
  await row('运行会话').and(page.locator('[aria-current="true"]')).waitFor()
  await waitForChatCount(1)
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
        if(window.failCancellation)throw Error('模拟停止失败')
        return
      }
      return invoke(method,args)
    }
  })
  await input.fill('开始运行')
  await input.press('Enter')
  await page.waitForFunction(()=>window.finishAsk)
  await input.fill('等待处理的消息')
  await input.press('Enter')
  await page.waitForFunction(key=>JSON.parse(sessionStorage.getItem(key)).chats[0].queue.length===1,workspaceKey)

  await openDelete('运行会话')
  await page.evaluate(()=>{window.failCancellation=true})
  await confirm.click()
  await dialog.getByRole('alert').getByText('模拟停止失败',{exact:true}).waitFor()
  assert.equal((await savedWorkspace(page)).chats[0].title,'运行会话')

  await page.evaluate(()=>{window.failCancellation=false})
  await confirm.click()
  await page.waitForFunction(()=>window.desktopCalls.filter(call=>call.method==='cancel_ask').length===2)
  const [ask,...stopAttempts]=await page.evaluate(()=>window.desktopCalls.filter(call=>['ask','cancel_ask'].includes(call.method)))
  assert.ok(ask.args.runId)
  assert.ok(stopAttempts.every(call=>call.args.runId===ask.args.runId))
  assert.equal((await savedWorkspace(page)).chats[0].title,'运行会话')
  await page.evaluate(()=>window.finishAsk({result:{Err:'已停止生成'},events:[]}))

  const start=page.getByRole('button',{name:'开始对话',exact:true})
  await start.waitFor()
  await waitForChatCount(0)
  const saved=await savedWorkspace(page)
  assert.equal(saved.chat,-1)
  assert.deepEqual(saved.projects,[project])
  assert.deepEqual(await page.evaluate(key=>JSON.parse(sessionStorage.getItem(key)),projectFilesKey),[projectFile])
  assert.equal(await page.evaluate(()=>window.desktopCalls.filter(call=>call.method==='ask').length),1)

  await page.reload()
  await start.waitFor()
  await sidebar.getByText('暂无独立会话',{exact:true}).waitFor()
  assert.deepEqual((await savedWorkspace(page)).projects,[project])
  assert.deepEqual(errors,[])
  console.log('PASS 独立会话取消删除、保留当前会话、停止与重试、保留项目文件和重载')
}finally{await browser.close()}
