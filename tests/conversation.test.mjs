import {test} from 'node:test'
import assert from 'node:assert/strict'
import {send} from '../src/domain/conversation.ts'
import {seed} from '../src/data/seed.ts'
import {openTask,newTask,file,request,thread} from '../src/domain/workflow.ts'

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
