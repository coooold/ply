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

test('预览后改动草稿，再次确认不能覆盖或丢弃新版',()=>{
  const {w,t}=setup()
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
  send(w,'确认')
  assert.equal(t.rev,2)
  assert.equal(t.files[0].text,'v4')
})
test('上游确认绑定预览范围，新增受影响任务时需重审',()=>{
  const {w,r,t}=setup()
  send(w,'接管编辑')
  t.draft[0]+='\nexport const version = 2'
  send(w,'交还并送审')
  newTask(r,'上传归档','api',[t.id],[file('archive.js')])
  send(w,'确认')
  assert.equal(t.rev,1)
  assert.match(t.talk.messages.at(-1).text,/影响范围已变/)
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
