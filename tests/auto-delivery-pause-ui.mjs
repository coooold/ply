import assert from 'node:assert/strict'
import {after,test} from 'node:test'
import {launchBrowser} from './diagnostics/evidence.mjs'
import {openDesktop,projectFilesKey,savedWorkspace,workspaceKey} from './desktop-fixture.mjs'
import {button,chooseProject,projectFixture,requestRow,sendPrompt} from './fixtures/scenario-desktop.mjs'

const browser=await launchBrowser()
after(()=>browser.close())
const project=projectFixture('计算服务',{'sum.mjs':'export const sum = () => 0\n'})
const title='交付加法'
const message='解释负数如何参与加法。'

async function startDelivery(page,pauseAt){
  page.setDefaultTimeout(5000)
  await openDesktop(page)
  await chooseProject(page,project)
  await page.evaluate(({pauseAt,key,root,message})=>{
    const core=window.__TAURI__.core,invoke=core.invoke
    window.calls=[]
    function respond(stage,answer){
      window.calls.push(stage)
      if(stage===pauseAt)return new Promise(resolve=>{window.releaseDeliveryStep=()=>resolve(answer)})
      return answer
    }
    core.Channel=class{}
    core.invoke=async(method,args)=>{
      if(method==='run_auto_tests')return respond('test',{runner:'npm test',output:'负数测试通过',passed:true})
      if(method!=='ask'||args.pstack==='initial')return invoke(method,args)
      args.events?.onmessage({type:'ready'})
      if(args.prompt.startsWith('你正在 Ply2 需求节点会话中工作。')){
        const {selectedNode}=JSON.parse(args.prompt.split('\n').at(-1))
        const calls=selectedNode==='plan'?[{name:'create_tasks',arguments:{tasks:[{name:'实现加法',project:'计算服务',deps:[]}]}}]:[]
        calls.push({name:'advance_node',arguments:{summary:selectedNode+' 已完成'}})
        return respond(selectedNode,JSON.stringify({calls}))
      }
      if(args.prompt.includes('请作为独立审查者'))return respond('task-review',JSON.stringify({passed:true,summary:'负数加法正确'}))
      if(args.prompt.includes(message))return respond('chat','负数可以直接相加。')
      const files=JSON.parse(sessionStorage.getItem(key))
      files.find(file=>file.root===root&&file.path==='sum.mjs').text='export const sum = (a,b) => a+b\n'
      sessionStorage.setItem(key,JSON.stringify(files))
      return respond('develop','加法已实现。')
    }
  },{pauseAt,key:projectFilesKey,root:project.project.root,message})
  await button(page,'新建需求').click()
  const dialog=page.getByRole('dialog',{name:'新建需求'})
  await dialog.getByLabel('需求内容或链接').fill(title+'\n实现两个数字相加，覆盖负数。')
  if(!await button(dialog,'移除 '+project.project.name).count())await button(dialog,project.project.name).click()
  await button(dialog,'自动交付').click()
  await page.waitForFunction(()=>typeof window.releaseDeliveryStep==='function')
}

async function completed(page){
  await page.waitForFunction(key=>JSON.parse(sessionStorage.getItem(key))?.requests[0]?.flow?.current===null,workspaceKey)
  const [r]=(await savedWorkspace(page)).requests
  const task=r.tasks.find(t=>t.kind==='开发')
  assert.equal(task.phase,'已验收')
  assert.equal(task.accepted,task.rev)
  assert.equal(task.talk.hold,undefined)
  assert.equal(r.flow.results.review,'review 已完成')
  assert.equal(r.flow.results.archive,'archive 已完成')
  return {r,task,calls:await page.evaluate(()=>window.calls)}
}

test('自动测试期间排入普通消息，回复一次后仍自动验收并归档',async()=>{
  const page=await browser.newPage({viewport:{width:1280,height:800}})
  try{
    await startDelivery(page,'test')
    await sendPrompt(page,message)
    await page.waitForFunction(({key,message})=>JSON.parse(sessionStorage.getItem(key))?.requests[0]?.tasks
      .find(task=>task.kind==='开发')?.talk.queue.some(turn=>turn.text===message),{key:workspaceKey,message})
    await page.evaluate(()=>window.releaseDeliveryStep())
    const {task,calls}=await completed(page)
    assert.equal(calls.filter(stage=>stage==='chat').length,1)
    assert.equal(calls.filter(stage=>stage==='test').length,1)
    assert.equal(task.talk.messages.filter(reply=>reply.text==='负数可以直接相加。').length,1)
  }finally{await browser.closePage(page)}
})

test('整体评审收到回复时需求已暂停，恢复后使用同一次回复自动归档',async()=>{
  const page=await browser.newPage({viewport:{width:1280,height:800}})
  try{
    await startDelivery(page,'review')
    const request=requestRow(page,title)
    await button(request,title).click({button:'right'})
    await page.getByRole('menuitem',{name:'暂停需求',exact:true}).click()
    await page.waitForFunction(key=>JSON.parse(sessionStorage.getItem(key))?.requests[0]?.paused===true,workspaceKey)
    await page.evaluate(async()=>{
      window.releaseDeliveryStep()
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))
    })
    const [paused]=(await savedWorkspace(page)).requests
    assert.equal(paused.flow.current,'review')
    assert.equal(paused.flow.results.review,undefined)
    await button(request,'恢复需求').click()
    const {r,calls}=await completed(page)
    assert.deepEqual(calls.filter(stage=>stage==='review'||stage==='archive'),['review','archive'])
    assert.equal(r.flow.sessions.review.hold,undefined)
  }finally{await browser.closePage(page)}
})
