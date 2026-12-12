import {test} from 'node:test'
import assert from 'node:assert/strict'
import {send,workspaceInput} from '../src/domain/conversation.ts'
import {seed} from '../src/data/seed.ts'
import {advance,openTask,newTask,file,request,thread} from '../src/domain/workflow.ts'

function setup(){
  const w=seed(),r=request('对账单归档','reports')
  const t=newTask(r,'生成对账单','reports',[],[file('generate.js','export const format = 1')])
  w.requests.push(r)
  w.chats.push({...thread(),title:'工作笔记'})
  openTask(w,0,t)
  return {w,r,t}
}

test('疑问、否定与独立会话不能推进任务',()=>{
  const {w,r,t}=setup()
  for(const q of ['不要接管','可以接管吗？','能不能暂停需求','如何提交审查','接管编辑？','提交审查？'])send(w,q)
  assert.equal(t.draft,undefined)
  assert.equal(t.phase,'开发')
  assert.equal(r.paused,false)
  w.chat=0
  send(w,'接管编辑')
  assert.equal(t.draft,undefined)
})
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
test('旧的需求指令不会切换任务对话或创建其他任务',()=>{
  const {w,r,t}=setup()
  const total=r.tasks.length
  send(w,'新建任务 校验')
  assert.equal(r.tasks.length,total)
  send(w,'需求对话')
  send(w,'新建任务 校验 | web | test.ts | T2,T'+t.id)
  assert.equal(r.tasks.length,total)
  assert.equal(r.selected,t.id)
  assert.match(t.talk.messages.at(-1).text,/左侧需求标题/)
  assert.equal(r.overview,undefined)
})
test('旧的对话导航指令提示从左侧选择，保留当前任务',()=>{
  const {w,r,t}=setup()
  const other=newTask(r,'校验归档','reports',[],[file('verify.js')])
  for(const command of ['切换到需求','返回需求','打开需求对话',`返回 T${other.id}`,`打开 T${other.id}`]){
    assert.ok(workspaceInput(command,false))
    send(w,command)
    assert.equal(r.selected,t.id)
    assert.match(t.talk.messages.at(-1).text,/左侧任务树/)
  }
})
test('项目未执行测试时，任务对话无法登记为已通过',()=>{
  const {w,r,t}=setup()
  t.root='/workspace/reports'
  advance(r,t)
  advance(r,t)
  send(w,'测试通过 所有样本与预期相符')
  assert.equal(t.phase,'测试')
  assert.equal(t.test,undefined)
  assert.match(t.talk.messages.at(-1).text,/测试运行器/)
})
