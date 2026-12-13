import assert from 'node:assert/strict'
import test from 'node:test'
import {newTask,request} from '../src/domain/workflow.ts'
import {attributeChanges} from '../src/domain/taskRuns.ts'
import {checkpointDiff,checkpointRestore,finishCheckpointRestore,recordCheckpoint} from '../src/domain/checkpoints.ts'

const change=(path,before,after,status='modified',head='head')=>({root:'/repo',path,head,branch:'main',status,before,after})
const run=(r,t,before,after,title)=>{
  attributeChanges(r,t,before,after)
  recordCheckpoint(t,before,after,title)
}

test('任务轮次恢复前保留已有改动，恢复后更新变更和任务版本',()=>{
  const r=request('需求','api')
  const t=newTask(r,'功能','api',[],[])
  const dependency=newTask(r,'下游','api',[t.id],[])
  const a=change('a','base','existing')
  const first=[{...a,after:'first'},change('b','','added','added')]
  const second=[{...a,after:'second'},first[1],change('c','base','', 'deleted')]
  run(r,t,[a],first,'第一次执行')
  run(r,t,first,second,'第二次执行')
  const [round1,round2]=t.changeCheckpoints
  assert.deepEqual(checkpointDiff(round2).map(file=>[file.path,file.before,file.after]),[['a','first','second'],['c','base','']])
  const plan=checkpointRestore(t,round1.id)
  assert.deepEqual(plan.files.map(({path,expected,restore})=>[path,expected.present,expected.text,restore.present,restore.text]),[
    ['a',true,'second',true,'existing'],['b',true,'added',false,''],['c',false,'',true,'base']
  ])
  const rev=t.rev
  t.review=t.test=t.accepted=rev
  t.phase='已验收'
  dependency.accepted=dependency.rev
  finishCheckpointRestore(r,t,plan)
  assert.deepEqual(t.changes,[])
  assert.equal(t.rev,rev+1)
  assert.equal(t.review,undefined)
  assert.equal(t.test,undefined)
  assert.equal(t.accepted,undefined)
  assert.equal(dependency.accepted,undefined)
  assert.equal(t.phase,'开发')
  assert.ok(round1.restoredAt&&round2.restoredAt)
  assert.throws(()=>checkpointRestore(t,round1.id),/已恢复/)
})

test('任务轮次之间同一文件出现外部编辑时拒绝覆盖',()=>{
  const r=request('需求','api')
  const t=newTask(r,'功能','api',[],[])
  run(r,t,[],[change('a','base','first')],'第一次执行')
  run(r,t,[change('a','base','external')],[change('a','base','second')],'第二次执行')
  const [first,second]=t.changeCheckpoints
  assert.throws(()=>checkpointRestore(t,first.id),/轮次之间另有改动/)
  const plan=checkpointRestore(t,second.id)
  assert.equal(plan.files[0].restore.text,'external')
  assert.ok(!first.restoredAt&&!second.restoredAt)
})
