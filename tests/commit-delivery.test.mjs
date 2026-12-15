import assert from 'node:assert/strict'
import test from 'node:test'
import {deliverySelection} from '../src/application/commitDelivery.ts'
import {attributeChanges} from '../src/domain/taskRuns.ts'
import {requestPlanReferences,requestReviewReportPath} from '../src/domain/planFiles.ts'
import {newTask,request} from '../src/domain/workflow.ts'

const root='/projects/calc',branch='refs/heads/ply/req',head='head'
const change=(before,after,beforeVersion,afterVersion,path='sum.js')=>
  ({root,branch,head,path,before,after,beforeVersion,afterVersion,status:'modified'})

function acceptedTask(r,name,before,after){
  const task=newTask(r,name,'calc',[],[])
  attributeChanges(r,task,before,after)
  task.phase='已验收'
  task.review=task.test=task.accepted=task.rev
  return task
}

test('归档不提交混有任务前编辑或未关联的路径',()=>{
  const r=request('合计','calc')
  r.primaryRoot=root
  const original=change('base','existing','100644:base','100644:prior:prior')
  const current=change('base','task after existing','100644:base','100644:now:now')
  const t=acceptedTask(r,'接口',[original],[current])
  assert.deepEqual(deliverySelection(r,root,branch,head,[current]),[])
  assert.deepEqual(deliverySelection(r,root,branch,head,[]),[])
  assert.throws(()=>deliverySelection(r,root,branch,'other',[current]),/分支或版本已变化/)
  const unrelated=change('','user edit','','100644:unrelated:unrelated','mine.txt')
  const {path}=requestPlanReferences(r)[0]
  const plan={...unrelated,path,after:r.tasks[0].files[0].text}
  assert.deepEqual(deliverySelection(r,root,branch,head,[{...plan,after:'external edit'}]),[])
  assert.deepEqual(deliverySelection(r,root,branch,head,[unrelated,plan]),[plan])
  const report={...unrelated,path:requestReviewReportPath(r).path,after:'<!doctype html><h1>评审通过</h1>'}
  assert.equal(report.path,path.replace(/product\.md$/,'review.html'))
  assert.deepEqual(deliverySelection(r,root,branch,head,[report]),[])
  r.reviewReport={html:report.after}
  assert.deepEqual(deliverySelection(r,root,branch,head,[{...report,after:report.after+'外部修改'}]),[])
  assert.deepEqual(deliverySelection(r,root,branch,head,[{...report,path:report.path.replace(r.id,crypto.randomUUID())}]),[])
  assert.deepEqual(deliverySelection(r,root,branch,head,[report]),[report])
  assert.equal(t.changes[0].commit,undefined)
})
