import assert from 'node:assert/strict'
import {editingKeys} from './fixtures/editing-keys.mjs'
import {launchBrowser} from './diagnostics/evidence.mjs'
import {openDesktop,associateChatProject,savedWorkspace,workspaceKey} from './desktop-fixture.mjs'

const browser=await launchBrowser()
const page=await browser.newPage({viewport:{width:1280,height:800}})
const errors=[]
page.on('pageerror',error=>errors.push(error.message))
page.setDefaultTimeout(5000)
const button=(name,scope=page)=>scope.getByRole('button',{name,exact:true})
const plan=page.locator('.markdown-body[contenteditable]')
const tab=name=>page.getByRole('tab',{name,exact:true})
const filesKey=workspaceKey+'.projectFiles'
const files=()=>page.evaluate(key=>JSON.parse(sessionStorage.getItem(key)),filesKey)
const requests=async()=>(await savedWorkspace(page)).requests
const request=index=>page.locator('.sidebar-request').nth(index)
const node=(index,id)=>request(index).locator('[data-node-id="'+id+'"] .sidebar-flow-node')
const create=async(title,choose=false)=>{
  await button('新建需求').click()
  await page.getByLabel('需求内容或链接').fill(title)
  if(choose)await button('web',page.locator('.projectOptions')).click()
  await button('创建需求').click()
}
try{
  await openDesktop(page)
  await button('新建会话').click()
  const root=await associateChatProject(page,'web')
  await page.evaluate(()=>{
    const bridge=window.__TAURI__.core,invoke=bridge.invoke
    bridge.invoke=async(method,args)=>{
      if(method==='ask'&&args.prompt.includes('按地区导出')){
        return new Promise(resolve=>{window.finishFirst=()=>resolve(invoke(method,args))})
      }
      if(method==='write_plan_file'&&window.failPlan)throw Error('模拟项目写入失败')
      if(method==='write_plan_file'&&window.deferPlan){
        window.deferPlan=false
        const saved=await invoke(method,args)
        return new Promise(resolve=>{window.finishPlan=()=>resolve(saved)})
      }
      if(method==='ask'&&args.pstack==='product')return JSON.stringify({calls:[
        {name:'write_plan',arguments:{document:'product',markdown:'# 修订的产品目标'}},
        {name:'advance_node',arguments:{summary:'产品方案完成'}}
      ]})
      return invoke(method,args)
    }
  })
  await create('按地区导出')
  await page.waitForFunction(()=>window.finishFirst)
  await create('批量下载发票',true)
  await page.waitForFunction(key=>JSON.parse(sessionStorage.getItem(key))?.length===2,filesKey)
  assert.ok(await node(1,'technical').isDisabled())
  await node(1,'product').click()
  await plan.filter({hasText:'批量下载发票'}).waitFor()
  await page.evaluate(()=>window.finishFirst())
  await page.waitForFunction(key=>JSON.parse(sessionStorage.getItem(key))?.length===4,filesKey)
  const [first,other]=await requests()
  assert.notEqual(first.id,other.id)
  for(const r of [first,other]){
    for(const task of r.tasks){
      const file=task.files[0],path='.ply2/requirements/'+r.id+'/'+file.path
      assert.equal((await files()).find(f=>f.path===path&&f.root===root).text,file.text)
    }
  }
  assert.equal(await tab('product.md').getAttribute('aria-selected'),'true')
  const path='.ply2/requirements/'+other.id+'/technical.md'
  const productPath=path.replace('technical.md','product.md')
  await button('关闭 product.md').click()
  await node(1,'product').click()
  await node(1,'product').click()
  assert.equal(await tab('product.md').count(),1)
  await plan.press(editingKeys.documentEnd)
  await page.keyboard.insertText(' · 人工补充')
  await plan.press('ControlOrMeta+s')
  await page.waitForFunction(key=>JSON.parse(sessionStorage.getItem(key)).requests[1].tasks[0].rev===2,workspaceKey)
  const editedProduct=(await files()).find(f=>f.path===productPath).text
  assert.match(editedProduct,/人工补充/)
  await page.screenshot({path:'.cache/parallel-plans.png'})
  await page.evaluate(()=>{window.failPlan=true})
  await button('执行产品方案设计',request(1)).click()
  await page.getByRole('log').getByText(/模拟项目写入失败/).waitFor()
  assert.equal((await requests())[1].flow.current,'product')
  assert.equal((await requests())[1].tasks[0].files[0].text,editedProduct)
  await page.evaluate(()=>{window.failPlan=false;window.deferPlan=true})
  await button('执行产品方案设计',request(1)).click()
  await page.waitForFunction(()=>window.finishPlan)
  await request(1).locator('.sidebar-request-header .req').click({button:'right'})
  await page.getByRole('menuitem',{name:'暂停需求',exact:true}).click()
  await page.evaluate(()=>window.finishPlan())
  await page.getByRole('log').getByText(/需求已暂停/).waitFor()
  assert.equal((await requests())[1].flow.current,'product')
  assert.equal((await requests())[1].tasks[0].files[0].text,editedProduct)
  assert.equal((await files()).find(f=>f.path===productPath).text,editedProduct)
  await button('恢复需求',request(1)).click()
  await button('执行产品方案设计',request(1)).click()
  await page.waitForFunction(key=>JSON.parse(sessionStorage.getItem(key)).requests[1].flow.current==='technical',workspaceKey)
  assert.equal((await files()).find(f=>f.path===productPath).text,'# 修订的产品目标')
  await node(1,'technical').click()
  await plan.press(editingKeys.documentEnd)
  await page.keyboard.insertText(' · 待保存')
  await page.evaluate(({key,path})=>{
    const files=JSON.parse(sessionStorage.getItem(key))
    files.find(f=>f.path===path).text='# 外部修改'
    sessionStorage.setItem(key,JSON.stringify(files))
  },{key:filesKey,path})
  await button('保存').click()
  await page.getByText(/方案文件已变化/).waitFor()
  assert.equal((await files()).find(f=>f.path===path).text,'# 外部修改')
  await page.reload()
  await plan.filter({hasText:'待保存'}).waitFor()
  await button('关闭 technical.md').click()
  await button('放弃并关闭').click()
  await node(1,'technical').click()
  await plan.filter({hasText:'外部修改'}).waitFor()
  await node(0,'product').click()
  await plan.filter({hasText:'按地区导出'}).waitFor()
  assert.equal((await requests())[0].tasks[0].files[0].text,first.tasks[0].files[0].text)
  assert.deepEqual(errors,[])
  console.log('PASS 同项目并发生成、需求目录隔离、重新打开、人工与节点写盘、冲突和重启恢复')
}finally{await browser.close()}
