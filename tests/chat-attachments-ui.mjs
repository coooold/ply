import assert from 'node:assert/strict'
import {launchBrowser} from './diagnostics/evidence.mjs'
import {associateChatProject,openDesktop,savedWorkspace,workspaceKey} from './desktop-fixture.mjs'

const browser=await launchBrowser()
const page=await browser.newPage({viewport:{width:1280,height:800}})
page.setDefaultTimeout(5000)
const errors=[]
page.on('pageerror',error=>errors.push(error.message))
const button=(name,scope=page)=>scope.getByRole('button',{name,exact:true})
const composer=page.locator('.compose')
const input=page.getByRole('textbox',{name:'输入消息'})
const pending=composer.getByRole('list',{name:'待发送的上下文'})
const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jLb8AAAAASUVORK5CYII='
const sample='const selected = 1\nconst after = 2'
try{
  await openDesktop(page)
  await button('新建会话').click()
  const root=await associateChatProject(page,'context-fixture')
  await page.evaluate(({key,root,sample})=>{
    sessionStorage.setItem(key+'.projectFiles',JSON.stringify([{
      root,path:'sample.ts',text:sample,base:sample,branch:'main',head:'12345678'
    }]))
  },{key:workspaceKey,root,sample})
  await page.reload()
  const sourceFile=button('sample.ts',page.getByRole('complementary',{name:'项目文件'}))
  await sourceFile.click({button:'right'})
  await page.getByRole('menuitem',{name:'将文件添加到对话'}).click()
  await pending.getByText('sample.ts',{exact:true}).waitFor()
  await sourceFile.click()
  const editor=page.getByRole('textbox',{name:'sample.ts',exact:true})
  await editor.press('ControlOrMeta+Home')
  await editor.press('Shift+End')
  await editor.press('Shift+F10')
  await page.getByRole('menuitem',{name:'将选区添加到对话'}).click()
  await pending.getByText('sample.ts · 1 行',{exact:true}).waitFor()

  await composer.locator('input[type=file]').setInputFiles({
    name:'README.txt',mimeType:'text/plain',buffer:Buffer.from('附加说明')
  })
  await pending.getByText('README.txt').waitFor()
  await button('移除 README.txt',composer).click()
  await input.evaluate((el,base64)=>{
    const bytes=Uint8Array.from(atob(base64),char=>char.charCodeAt(0))
    const clipboardData=new DataTransfer()
    clipboardData.items.add(new File([bytes],'截图.png',{type:'image/png'}))
    el.dispatchEvent(new ClipboardEvent('paste',{clipboardData,bubbles:true,cancelable:true}))
  },png)
  await pending.getByText('截图.png').waitFor()
  await page.waitForFunction(key=>{
    const state=JSON.parse(sessionStorage.getItem(key))
    return state.chats[state.chat].attachments?.length===3
  },workspaceKey)
  await page.reload()
  await pending.getByText('截图.png').waitFor()
  await pending.locator('img').waitFor()
  await button('发送消息').click()
  await page.getByRole('log').getByRole('list',{name:'消息上下文'}).getByText('截图.png').waitFor()
  await page.waitForFunction(()=>window.desktopCalls.some(call=>call.method==='ask'&&call.args.images?.length===1))
  const sent=await page.evaluate(()=>window.desktopCalls.find(call=>call.method==='ask'&&call.args.images?.length===1).args)
  assert.match(sent.prompt,/const selected = 1\\nconst after = 2/)
  const attachments=JSON.parse(sent.prompt.slice(sent.prompt.lastIndexOf('\n')+1))
  assert.deepEqual(attachments.map(item=>item.content),[sample,sample.split('\n')[0],undefined])
  const workspace=await savedWorkspace(page)
  const stored=workspace.chats[workspace.chat].messages[0].attachments
  assert.deepEqual(sent.images,[stored[2].id])
  assert.equal(stored[2].data,undefined)
  assert.deepEqual(errors,[])
  console.log('PASS 聊天附件：项目文件、选区、上传、粘贴、草稿恢复和发送')
}finally{await browser.close()}
