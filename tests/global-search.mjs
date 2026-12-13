import assert from 'node:assert/strict'
import {mkdir} from 'node:fs/promises'
import {launchBrowser} from './diagnostics/evidence.mjs'
import {seed} from '../src/data/seed.ts'
import {newTask,request,thread} from '../src/domain/workflow.ts'
import {openDesktop,workspaceKey} from './desktop-fixture.mjs'

await mkdir('.cache',{recursive:true})
const browser=await launchBrowser()
const page=await browser.newPage({viewport:{width:1280,height:800}})
page.setDefaultTimeout(4000)
const errors=[]
page.on('pageerror',error=>errors.push(error.message))
const press=key=>page.keyboard.press(key)
const popup=page.getByRole('dialog',{name:'全局搜索'})
const input=popup.getByRole('combobox',{name:'全局搜索'})
const open=async()=>{await press('Shift');await press('Shift');await input.waitFor()}
const tab=name=>popup.getByRole('tab',{name,exact:true})
const result=title=>popup.getByRole('listbox').getByRole('option').filter({hasText:title})
const settle=()=>popup.getByRole('status').filter({hasText:/项结果/}).waitFor()
try{
  await openDesktop(page)
  // A same-origin page exercises the packaged Web Worker instead of file:// fallback.
  await page.route('http://localhost/**',route=>{
    const path=new URL(route.request().url()).pathname
    return ['/index.html','/app.js','/app.css','/searchWorker.js'].includes(path)?
      route.fulfill({path:(process.env.PLY2_DIST??'dist')+path}):route.abort()
  })
  await page.goto('http://localhost/index.html')
  const w=seed()
  const api={name:'api',root:'C:/fixture/api'},web={name:'web',root:'C:/fixture/web'}
  w.projects=[api,web]
  const code=[
    'export interface Report { render(): string }',
    'export class OrderService {',
    '  orderId = 1',
    '  findOrder() { return "Order found" }',
    '  submitOrder() { return this.findOrder() }',
    '}',
    'function createOrder() {}'
  ].join('\r\n')
  const files=[
    {...api,path:'src/OrderService.ts',text:code},
    {...web,path:'src/OrderService.ts',text:'class WebOrder { findOrder() {} }'},
    {...web,path:'notes.md',text:'# 测试\norder found\nOrder founded\nOrder found'},
    ...Array.from({length:105},(_,i)=>({...api,path:'lib/item'+i+'.ts',text:'export const item'+i+' = '+i}))
  ].map(f=>({...f,base:f.text,head:'12345678',branch:'main'}))
  await page.evaluate(({w,files,key})=>{
    sessionStorage.setItem(key,JSON.stringify(w))
    sessionStorage.setItem(key+'.projectFiles',JSON.stringify(files))
  },{w,files,key:workspaceKey})
  await page.reload()
  await page.locator('.ide-file-group').nth(1).waitFor()
  await open()
  await press('Tab')
  assert.equal(await tab('类与类型').getAttribute('aria-selected'),'true')
  await input.fill('OS')
  await result('OrderService').waitFor()
  await settle()
  assert.equal(await popup.locator('.hit').count(),1)
  await press('Shift+Tab')
  await input.fill('Order')
  await settle()
  await page.screenshot({path:'.cache/search-all.png'})
  await tab('符号').click()
  await input.fill('OrderService.fO')
  await result('OrderService.findOrder').waitFor()
  await press('Enter')
  await page.locator('.cm-jump-target').filter({hasText:'findOrder'}).waitFor()
  assert.match(await page.locator('.cm-activeLine').innerText(),/Order found/)
  await open()
  await popup.getByRole('button',{name:'当前文件结构'}).click()
  await result('OrderService.submitOrder').waitFor()
  await settle()
  assert.equal(await result('WebOrder').count(),0)
  await page.screenshot({path:'.cache/search-structure.png'})
  await press('Shift');await press('Shift')
  await input.fill('findOrder')
  await settle()
  assert.equal(await popup.locator('.hit').count(),2)
  await popup.getByLabel('搜索范围').selectOption({label:'web'})
  await settle()
  assert.equal(await popup.locator('.hit').count(),1)
  await tab('文本').click()
  await input.fill('Order found')
  await settle()
  assert.equal(await popup.locator('.hit').count(),3)
  for(const name of ['区分大小写','全字匹配'])await popup.getByRole('button',{name}).click()
  await settle()
  assert.equal(await popup.locator('.hit').count(),1)
  await press('Enter')
  await page.locator('.cm-activeLine').filter({hasText:'Order found'}).waitFor()
  await open()
  await input.fill('src/OS.ts:3:3')
  await result('api').click()
  await page.locator('.cm-jump-target').filter({hasText:'orderId'}).waitFor()
  await page.locator('.cm-content').press('ControlOrMeta+End')
  await page.keyboard.insertText('\nexport const draftOnly = 123')
  await open()
  await tab('符号').click()
  await input.fill('draftOnly')
  await result('draftOnly').waitFor()
  await input.fill('item')
  await settle()
  await popup.getByText('显示更多结果').click()
  await settle()
  assert.equal(await popup.locator('.hit').count(),105)
  await press('ArrowDown')
  await press('Enter')
  await page.locator('.cm-jump-target').filter({hasText:'item1'}).waitFor()
  await page.setViewportSize({width:980,height:620})
  await open()
  await input.fill('/自动换行')
  assert.equal(await popup.evaluate(el=>el.scrollWidth<=el.clientWidth&&el.getBoundingClientRect().bottom<=innerHeight),true)
  await press('Enter')
  await page.getByLabel('自动换行').waitFor()
  await press('Escape')
  await open()
  await tab('符号').click()
  await input.fill('createOrder')
  await input.fill('WebOrder.findOrder')
  await press('Enter')
  await page.locator('.cm-activeLine').filter({hasText:'class WebOrder'}).waitFor()
  assert.equal(await page.locator('.cm-jump-target').innerText(),'findOrder')
  await open()
  await press('Escape')
  await popup.waitFor({state:'hidden'})

  const req=request('验收工作流',api.name)
  const task=newTask(req,'同步账单',api.name,[1],[])
  req.projectRoots=[api.root]
  req.primaryRoot=api.root
  w.requests=[req]
  w.chats=[{...thread(),title:'独立会话',messages:[{from:'我',text:'搜索相同内容'}]}]
  task.talk.messages=[{
    from:'我',text:'搜索相同内容',context:[{kind:'方案',label:'运行时方案',path:'plan.md'}],
    trace:{agent:'Claude',startedAt:Date.now(),outcome:'done',duration:932,steps:[{id:'read',title:'读取文件',status:'done',startedAt:50}],
      rounds:[{startedAt:0,finishedAt:900,outcome:'done',usage:{inputTokens:1450,outputTokens:62,costUsd:.0012}}]}
  }]
  task.changeComments=[{id:'review-search',version:1,root:api.root,path:'src/OrderService.ts',side:'new',line:4,code:'findOrder()',text:'独立审查找到待修复分支'}]
  await page.evaluate(({w,key})=>sessionStorage.setItem(key,JSON.stringify(w)),{w,key:workspaceKey})
  await page.reload()
  await page.locator('.sidebar-request .req').waitFor()
  await open()
  await tab('需求与会话').click()
  await input.fill('搜索相同内容')
  await settle()
  assert.equal(await result('搜索相同内容').count(),2)
  await result('同步账单').click()
  await page.getByRole('log').getByText('搜索相同内容').waitFor()
  assert.match(await page.locator(':focus').innerText(),/搜索相同内容/)
  await page.getByText('会话详情',{exact:true}).click()
  const context=page.getByRole('region',{name:'当前上下文'})
  await context.getByText('T1 产品方案设计',{exact:false}).waitFor()
  await page.getByRole('region',{name:'会话资源用量'}).getByText('输入 1,450 tokens',{exact:true}).waitFor()
  await page.getByRole('region',{name:'执行时间线'}).getByRole('button',{name:/搜索相同内容/}).click()
  assert.match(await page.locator(':focus').innerText(),/搜索相同内容/)
  await page.getByRole('button',{name:'1 项操作'}).click()
  await page.getByRole('region',{name:'本次引用'}).getByText('运行时方案',{exact:false}).waitFor()
  await open()
  await input.fill('独立审查找到待修复分支')
  await result('审查评论').click()
  const history=page.locator('.task-change-history')
  await history.getByText('独立审查找到待修复分支',{exact:true}).waitFor()
  assert.match(await page.locator(':focus').innerText(),/独立审查找到待修复分支/)
  assert.deepEqual(errors,[])
  console.log('PASS 双 Shift、跨项目后台索引、类与成员、草稿、定位、全文过滤、分页、设置跳转、历史消息、审查评论及会话详情')
}catch(error){
  console.error(errors,await popup.allInnerTexts())
  throw error
}finally{await browser.close()}

