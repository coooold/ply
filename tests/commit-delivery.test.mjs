import assert from 'node:assert/strict'
import test from 'node:test'
import {deliverySelection,recordDeliveryCommit} from '../src/application/commitDelivery.ts'
import {attributeChanges} from '../src/domain/taskRuns.ts'
import {requestPlanReferences} from '../src/domain/planFiles.ts'
import {newTask,request} from '../src/domain/workflow.ts'

const root='/projects/calc',branch='refs/heads/ply2/req',head='head'
const change=(before,after,beforeVersion,afterVersion,path='sum.js')=>
  ({root,branch,head,path,before,after,beforeVersion,afterVersion,status:'modified'})

function acceptedTask(r,name,before,after){
  const task=newTask(r,name,'calc',[],[])
  attributeChanges(r,task,before,after)
  task.phase='已验收'
  task.review=task.test=task.accepted=task.rev
  return task
}

test('自动交付提交多任务共同验收的文件和本需求方案，给各任务记录同一提交',()=>{
  const r=request('合计','calc')
  r.primaryRoot=root
  r.tasks[0].files[0].text='# 产品方案'
  const first=change('base','step 1','100644:base','100644:one:one')
  const second=change('base','step 2','100644:base','100644:two:two')
  const firstTask=acceptedTask(r,'接口',[],[first])
  const secondTask=acceptedTask(r,'参数校验',[first],[second])
  const planPath=requestPlanReferences(r).find(doc=>doc.document==='product').path
  const planFile={...change('','# 产品方案','','100644:plan:plan',planPath),status:'added'}
  const result=deliverySelection(r,root,branch,head,[second,planFile])
  assert.deepEqual(result.selected.map(({file,records})=>[file.path,records.length]),[['sum.js',2],[planPath,0]])
  recordDeliveryCommit(result,root,'commit','交付合计')
  for(const task of [firstTask,secondTask]){
    assert.equal(task.changes[0].commit,'commit')
    assert.deepEqual(task.changeCommits.map(({hash,paths})=>({hash,paths})),[{hash:'commit',paths:['sum.js']}])
  }
  assert.deepEqual(r.tasks[0].changeCommits[0].paths,[planPath])
  assert.deepEqual(deliverySelection(r,root,branch,'commit',[]).selected,[])
})

test('自动交付拒绝任务前未归属的编辑、外部改动、不同 HEAD 与未匹配的方案',()=>{
  const r=request('合计','calc')
  r.primaryRoot=root
  const original=change('base','existing','100644:base','100644:prior:prior')
  const current=change('base','task after existing','100644:base','100644:now:now')
  const t=acceptedTask(r,'接口',[original],[current])
  assert.throws(()=>deliverySelection(r,root,branch,head,[current]),/与已验收版本不一致/)
  assert.throws(()=>deliverySelection(r,root,branch,head,[]),/已不在工作区/)
  assert.throws(()=>deliverySelection(r,root,branch,'other',[current]),/分支或版本已变化/)
  const unrelated=change('','user edit','','100644:unrelated:unrelated','mine.txt')
  assert.throws(()=>deliverySelection(r,root,branch,head,[unrelated]),/mine.txt 不属于/)
  const {path}=requestPlanReferences(r)[0]
  assert.throws(()=>deliverySelection(r,root,branch,head,[{...unrelated,path}]),/不属于/)
  assert.equal(t.changes[0].commit,undefined)
})
