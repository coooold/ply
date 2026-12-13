import assert from 'node:assert/strict'
import test from 'node:test'
import {newTask,request} from '../src/domain/workflow.ts'
import {attributeChanges} from '../src/domain/taskRuns.ts'
import {reviewContext} from '../src/domain/automation.ts'
import {handoffWorkflow} from '../src/domain/requestFlow.ts'
import {checkpointDiff,checkpointRestore,finishCheckpointRestore,recordCheckpoint} from '../src/domain/checkpoints.ts'

const change=(path,before,after,status='modified',head='head')=>({root:'/repo',path,head,branch:'main',status,before,after})
const run=(r,t,before,after,title)=>{
  attributeChanges(r,t,before,after)
  recordCheckpoint(t,before,after,title)
}

test('返修交接保留上轮审查证据，只有相邻的有效检查点使用增量',()=>{
  const r=request('需求','api')
  const task=newTask(r,'调整导航','api',[],[])
  const first=[change('title','old','v1'),change('lang','zh','en')]
  run(r,task,[],first,'首轮')
  assert.equal(reviewContext(task).审查范围,'完整')
  task.qualityLog=[{stage:'审查',rev:task.rev,passed:false,summary:'title 未更新'}]
  run(r,task,first,[change('title','old','v2'),first[1]],'修复')
  task.qualityLog.push({stage:'修复',rev:task.rev,summary:'更新 title'})
  const result=handoffWorkflow(r).tasks.find(item=>item.id===task.id).reviewContext
  assert.equal(result.审查范围,'增量')
  assert.equal(result.历次问题[0].summary,'title 未更新')
  assert.deepEqual(result.任务差异.map(f=>[f.path,f.before,f.after]),[['title','v1','v2']])
  assert.equal(result.全部变更.length,2)
  task.changeCheckpoints.at(-1).restoredAt=new Date().toISOString()
  assert.equal(reviewContext(task).审查范围,'完整')
})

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
