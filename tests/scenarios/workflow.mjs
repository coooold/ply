import assert from 'node:assert/strict'
import {openDesktop, savedWorkspace} from '../desktop-fixture.mjs'
import {
  button, composer, createRequirement, createTask, desktopCalls, emitAgentEvent,
  installLiveAgent, sendPrompt, taskRow
} from '../fixtures/scenario-desktop.mjs'

const log=page=>page.getByRole('log',{name:'会话消息',exact:true})
const statusButton=page=>button(page,'正在运行的 Agent')
const activity={id:'read-order',title:'读取订单模块',detail:'src/orders.ts',status:'running'}

async function startAgent(page,prompt){
  await openDesktop(page)
  await installLiveAgent(page)
  await button(page,'新建会话').click()
  await sendPrompt(page,prompt)
  await emitAgentEvent(page,activity)
}

export async function agentRunning({page,step}){
  const prompt='检查订单导出的状态提示'
  const delta='正在核对导出路径。'
  await step('发送指令并显示流式 Agent 状态',async()=>{
    await startAgent(page,prompt)
    await emitAgentEvent(page,{type:'text',text:delta})
    await log(page).getByText(delta,{exact:true}).waitFor()
    await button(page,'停止生成').waitFor()
    assert.match(await statusButton(page).innerText(),/运行 1 \/ /)
    assert.equal((await desktopCalls(page,'ask')).at(-1).prompt,prompt)
    await log(page).getByRole('button',{name:/读取订单模块/}).click()
    const item=log(page).getByRole('listitem').filter({hasText:activity.detail})
    await item.waitFor()
    assert.equal(await item.getAttribute('data-status'),'running')
  })
  await step('从运行列表返回活动会话',async()=>{
    await statusButton(page).click()
    const queue=page.getByRole('dialog',{name:'Agent 调度',exact:true})
    await queue.getByRole('button',{name:new RegExp(prompt+'.*Codex.*运行中')}).click()
    await queue.waitFor({state:'hidden'})
    await log(page).getByText(delta,{exact:true}).waitFor()
    assert.ok(await button(page,'停止生成').isVisible())
  })
}

export async function agentFailed({page,step}){
  const prompt='检查订单接口是否可读'
  const error='测试连接中断，请重试'
  await step('让 Agent 在流式响应时失败',async()=>{
    await startAgent(page,prompt)
    await emitAgentEvent(page,{...activity,status:'failed'})
    await page.evaluate(error=>window.scenarioAgent.reject(error),error)
    await log(page).getByText(error,{exact:true}).waitFor()
    await button(log(page),'重试').waitFor()
  })
  await step('核对失败记录、重试入口和空闲运行计数',async()=>{
    const failure=log(page).locator('.chat-activity[data-outcome=failed]')
    await failure.getByRole('button',{name:/执行失败/}).click()
    const item=failure.getByRole('listitem').filter({hasText:activity.detail})
    assert.equal(await item.getAttribute('data-status'),'failed')
    await button(page,'停止生成').waitFor({state:'hidden'})
    await button(page,'继续执行').waitFor()
    assert.match(await statusButton(page).innerText(),/运行 0 \/ /)
    assert.equal(await composer(page).inputValue(),prompt)
    const {chats,chat}=await savedWorkspace(page)
    assert.equal(chats[chat].hold,'失败')
  })
}

export async function requirementPaused({page,step}){
  const title='暂停订单导出需求'
  const otherTitle='独立的发票需求'
  const prompt='继续检查导出格式'
  const productNode=request=>request.locator('[data-node-id=product]')
  let request,other
  await step('创建两个独立需求并只暂停订单导出',async()=>{
    await openDesktop(page)
    request=await createRequirement(page,title)
    other=await createRequirement(page,otherTitle)
    await button(request,title).click({button:'right'})
    await page.getByRole('menuitem',{name:'暂停需求',exact:true}).click()
    await button(request,'恢复需求').waitFor()
    assert.equal(await productNode(request).getAttribute('data-state'),'paused')
    assert.equal(await productNode(other).getAttribute('data-state'),'current')
  })
  await step('确认暂停项只入队，另一需求仍能运行',async()=>{
    await button(request,'产品方案设计').click()
    const count=(await desktopCalls(page,'ask')).length
    await sendPrompt(page,prompt)
    await page.getByText('需求已暂停',{exact:true}).waitFor()
    await button(page,'排队 1').waitFor()
    assert.equal((await desktopCalls(page,'ask')).length,count)
    await button(other,'产品方案设计').click()
    const otherPrompt='核对发票字段'
    await sendPrompt(page,otherPrompt)
    await log(page).getByText(new RegExp('^已收到：.*'+otherPrompt)).waitFor()
    await button(request,'产品方案设计').click()
    await page.getByText('需求已暂停',{exact:true}).waitFor()
    assert.equal((await desktopCalls(page,'ask')).length,count+1)
    const {requests}=await savedWorkspace(page)
    const paused=requests.find(item=>item.title===title)
    assert.equal(paused.paused,true)
    assert.equal(paused.flow.sessions.product.queue[0].text,prompt)
    assert.equal(requests.find(item=>item.title===otherTitle).paused,false)
  })
}

export async function dependencyBlocked({page,step}){
  const title='订单验收依赖'
  const upstream='确认导出字段'
  const downstream='实现订单导出'
  const prompt='实现订单导出并记录结果'
  let request,upstreamId
  await step('创建前置任务及依赖它的开发任务',async()=>{
    await openDesktop(page)
    request=await createRequirement(page,title)
    await createTask(page,request,upstream)
    const {requests}=await savedWorkspace(page)
    upstreamId=requests[0].tasks.find(task=>task.name===upstream).id
    await createTask(page,request,downstream,new RegExp('T'+upstreamId+' '+upstream))
    await page.getByText('等待验收',{exact:true}).waitFor()
    assert.equal(await taskRow(request,downstream).getAttribute('aria-current'),'true')
    assert.equal(await button(page,'执行任务').count(),0)
  })
  await step('核对队列阻塞并通过等待项打开前置任务',async()=>{
    const count=(await desktopCalls(page,'ask')).length
    await sendPrompt(page,prompt)
    await page.getByText('等待 T'+upstreamId+' 验收',{exact:true}).waitFor()
    await button(page,'排队 1').waitFor()
    assert.equal((await desktopCalls(page,'ask')).length,count)
    await button(page,'查看 T'+upstreamId).click()
    assert.equal(await taskRow(request,upstream).getAttribute('aria-current'),'true')
    await taskRow(request,downstream).click()
    await page.getByText('等待 T'+upstreamId+' 验收',{exact:true}).waitFor()
    assert.equal((await desktopCalls(page,'ask')).length,count)
    const {requests}=await savedWorkspace(page)
    const task=requests[0].tasks.find(task=>task.name===downstream)
    assert.deepEqual(task.deps,[upstreamId])
    assert.equal(task.talk.queue[0].text,prompt)
  })
}
