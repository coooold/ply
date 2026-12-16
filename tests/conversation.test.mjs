import {test} from 'node:test'
import assert from 'node:assert/strict'
import {send} from '../src/domain/conversation.ts'
import {seed} from '../src/data/seed.ts'
import {openTask,newTask,file,request,thread} from '../src/domain/workflow.ts'
import {conversationTools} from '../src/ui/conversationTools.ts'
import {parseFlowReply} from '../src/domain/requestFlow.ts'

function setup(){
  const w=seed(),r=request('对账单归档','reports')
  const t=newTask(r,'生成对账单','reports',[],[file('generate.js','export const format = 1')])
  w.requests.push(r)
  w.chats.push({...thread(),title:'工作笔记'})
  openTask(w,0,t)
  return {w,r,t}
}

test('确认只适用于预览时的草稿和下游范围',()=>{
  const {w,r,t}=setup()
  send(w,'请接管这个任务')
  t.draft[0]='v2'
  send(w,'交还并送审')
  t.draft[0]='v3'
  send(w,'确认')
  assert.equal(t.rev,1)
  assert.equal(t.draft[0],'v3')
  send(w,'放弃草稿')
  t.draft[0]='v4'
  send(w,'确认')
  assert.equal(t.draft[0],'v4')
  send(w,'交还并送审')
  newTask(r,'上传归档','api',[t.id],[file('archive.js')])
  send(w,'确认')
  assert.equal(t.rev,1)
  assert.match(t.talk.messages.at(-1).text,/影响范围已变/)
  send(w,'交还并送审')
  send(w,'确认')
  assert.equal(t.rev,2)
  assert.equal(t.files[0].text,'v4')
})
test('Agent 工具绑定原任务，预览与确认分属两轮并保留当前输入框',async()=>{
  const {w,r,t}=setup()
  const target={request:r,task:t,channel:t.talk,title:t.name}
  const ops={edit:fn=>{fn();return true},exclusive:async fn=>fn(),projectBusy:()=>false}
  const execute=(active,action)=>active.execute(parseFlowReply(JSON.stringify({
    calls:[{name:'edit_task',arguments:{action}}]
  })).calls[0])
  const tools=(turn={})=>conversationTools(w,target,turn,ops)
  const other=newTask(r,'其他任务','reports',[],[file('other.js','other')])
  openTask(w,0,other)
  await execute(tools(),'take')
  assert.equal(other.draft,undefined)
  t.draft[0]='当前草稿'
  t.talk.draft='尚未发送的输入'
  const preview=tools()
  await execute(preview,'release')
  await assert.rejects(()=>execute(preview,'confirm'))
  assert.equal(t.rev,1)
  assert.equal(t.draft[0],'当前草稿')
  t.talk.pending.confirmationId='preview-seen-by-user'
  await execute(tools({text:'确认',editConfirmationId:t.talk.pending.confirmationId}),'confirm')
  assert.equal(t.rev,2)
  assert.equal(t.files[0].text,'当前草稿')
  assert.equal(t.talk.draft,'尚未发送的输入')
})

test('会话提示词的工具前缀不因排队状态改变而重排',()=>{
  const {w,r,t}=setup()
  const target={request:r,task:t,channel:t.talk,title:t.name}
  const prompt=()=>conversationTools(w,target,{id:'active'},{}).prompt('检查任务')
  const before=prompt()
  t.talk.queue=[{id:'later',text:'补充交付范围'}]
  const after=prompt()
  const stablePrefix=before.split(',"conversationOptions":')[0]
  assert.match(stablePrefix,/"name":"queue_turn"/)
  assert.equal(after.split(',"conversationOptions":')[0],stablePrefix)
  assert.deepEqual(JSON.parse(after.split('\n').at(-1)).排队消息,[{id:'later',text:'补充交付范围'}])
})

test('节点会话状态只带近期输入和待回复的首尾摘录',()=>{
  const {w,r}=setup()
  const c=r.flow.sessions.product=thread()
  const prior='目标'+('旧说明'.repeat(2000))+'最新约束'
  c.messages.push({from:'我',text:prior})
  c.awaitingReply='问题'+('补充背景'.repeat(2000))+'需要确认'
  const {state}=conversationTools(w,{request:r,node:'product',channel:c},{},{}).descriptors
  for(const [excerpt,head,tail] of [[state.近期用户输入.at(-1),'目标','最新约束'],[state.待回复,'问题','需要确认']]){
    assert.ok(excerpt.startsWith(head)&&excerpt.endsWith(tail))
    assert.ok(excerpt.length<1000)
  }
  assert.equal(c.messages.at(-1).text,prior)
})

test('重要澄清仅拦截来源任务，收件箱定位原会话并以用户回复继续原质量轮',async()=>{
  const {w,r,t}=setup()
  const {clarificationReply,inbox,nextTurn,resumeClarifiedTurn,visit}=await import('../src/domain/taskRuns.ts')
  const other=newTask(r,'核对汇总','reports',[],[])
  openTask(w,0,other)
  const target={request:r,task:t,channel:t.talk,title:t.name}
  const turn={id:'review',text:'仅审查这次改动',quality:{kind:'审查',rev:t.rev}}
  const tools=conversationTools(w,target,turn,{edit:fn=>{fn();return true}})
  const call={name:'request_clarification',arguments:{question:'旧版是否仍会消费该事件？',impact:'需要判定新旧消息处理是否会重复。'}}
  assert.ok(tools.has(call.name))
  assert.match(await tools.execute(call),/旧版是否仍会消费该事件/)
  assert.equal(t.talk.clarification.impact,call.arguments.impact)
  const [item]=inbox(w).filter(row=>row.reason==='待澄清')
  assert.equal(item.channel,t.talk)
  visit(w,item)
  assert.equal(r.selected,t.id)
  const planned={id:'more',text:'顺便修复另一个问题',automatic:true}
  t.talk.queue=[planned]
  assert.equal(nextTurn(target),undefined)
  assert.equal(other.talk.clarification,undefined)
  const reply=clarificationReply(t.talk,{id:'reply',text:'仍会消费，但仅在灰度环境。'})
  // The user reply is selected ahead of work already in the same queue.
  t.talk.queue.push(reply)
  assert.equal(nextTurn(target),reply)
  const resumed=resumeClarifiedTurn(t.talk,reply)
  assert.equal(resumed.text,reply.text)
  assert.deepEqual(resumed.quality,turn.quality)
  assert.deepEqual(resumed.clarificationContext,{...call.arguments,originalRequest:turn.text})
  await conversationTools(w,target,resumed,{edit:fn=>{fn();return true}}).execute({
    ...call,arguments:{...call.arguments,question:'灰度环境如何识别？'}
  })
  assert.equal(t.talk.clarification.originalRequest,turn.text,'后续追问不丢原任务目标')
  assert.equal(nextTurn(target),undefined,'旧回复不能释放新澄清')
})
