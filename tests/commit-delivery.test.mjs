import assert from 'node:assert/strict'
import test from 'node:test'
import {deliverySelection} from '../src/application/commitDelivery.ts'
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

test('归档自动提交按交付路径选择当前改动，保留未关联的路径',()=>{
  const r=request('合计','calc')
  r.primaryRoot=root
  const original=change('base','existing','100644:base','100644:prior:prior')
  const current=change('base','task after existing','100644:base','100644:now:now')
  const t=acceptedTask(r,'接口',[original],[current])
  assert.deepEqual(deliverySelection(r,root,branch,head,[current]),[current])
  assert.deepEqual(deliverySelection(r,root,branch,head,[]),[])
  assert.throws(()=>deliverySelection(r,root,branch,'other',[current]),/分支或版本已变化/)
  const unrelated=change('','user edit','','100644:unrelated:unrelated','mine.txt')
  const {path}=requestPlanReferences(r)[0]
  const plan={...unrelated,path}
  assert.deepEqual(deliverySelection(r,root,branch,head,[unrelated,plan]),[plan])
  assert.equal(t.changes[0].commit,undefined)
})
