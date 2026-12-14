import assert from 'node:assert/strict'
import test from 'node:test'
import {seed,upgrade} from '../src/data/seed.ts'
import {defaultAgentOptions} from '../src/domain/agents.ts'
import {acceptVerifiedTask,nextDeliveryNode} from '../src/domain/autoDelivery.ts'
import {applyReview,applyTests,reviewTask} from '../src/domain/automation.ts'
import {inbox} from '../src/domain/taskRuns.ts'
import {done,newTask,request,schedule} from '../src/domain/workflow.ts'

const root='/workspace/ledger'
const legacyMismatch='磁盘变更与任务记录不一致，请从「变更」重新关联后送审。'

function restoreWorkspace(phase,{automatic=false,accepted=false}={}){
  const workspace=seed()
  const requirement=request('账本导出','ledger')
  Object.assign(requirement,{primaryRoot:root,projectRoots:[root],projects:['ledger'],autoDeliver:automatic})
  workspace.chats=[]
  workspace.requests=[requirement]
  workspace.projects=[{root,name:'ledger',folder:false}]
  const task=newTask(requirement,'导出金额','ledger',[],[])
  Object.assign(task,{root,phase,changesError:legacyMismatch,changes:[{
    root,path:'ledger.csv',head:'a'.repeat(40),branch:'refs/heads/main',status:'modified',
    before:'total\n0\n',after:'total\n8\n'
  }]})
  if(phase!=='审查')task.review=task.rev
  if(phase==='验收'||phase==='已验收'){
    task.test=task.rev
    task.evidence='账本金额列以分为单位，导出测试通过。'
    task.run={rev:task.rev,runner:'npm test',output:task.evidence,passed:true,at:'2026-01-01T00:00:00Z'}
  }
  if(accepted)task.accepted=task.rev
  const restored=upgrade(JSON.parse(JSON.stringify(workspace)))
  const saved=restored.requests[0]
  return {workspace:restored,requirement:saved,task:saved.tasks.find(item=>item.id===task.id)}
}

test('恢复旧工作区后，收件箱按任务当前阶段显示待办',async t=>{
  for(const [phase,reason] of [['审查','待审查'],['测试','待测试'],['验收','待验收'],['已验收',undefined]]){
    await t.test(phase,()=>{
      const {workspace,task}=restoreWorkspace(phase,{accepted:phase==='已验收'})
      assert.deepEqual(inbox(workspace).filter(item=>item.task===task).map(item=>item.reason),reason?[reason]:[])
    })
  }
})

test('旧的变更待核对记录不妨碍有当版审查和通过测试的任务自动验收',()=>{
  const {workspace,requirement,task}=restoreWorkspace('审查',{automatic:true})
  const downstream=newTask(requirement,'汇总金额','ledger',[task.id],[])
  const downstreamStatus=()=>schedule(workspace).rows.find(row=>row.t===downstream).status
  assert.equal(downstreamStatus(),'等待依赖')

  reviewTask(requirement,task,defaultAgentOptions('Codex'))
  const review=task.talk.queue.shift().quality
  applyReview(requirement,task,review,'Codex','{"passed":true,"summary":"金额列按分输出"}')
  const verification=task.talk.queue.shift().quality
  assert.equal(acceptVerifiedTask(requirement,task),false)
  const result={runner:'npm test',output:'ledger exports cents',passed:true}
  applyTests(requirement,task,{...verification,rev:task.rev+1},result)
  assert.equal(task.run,undefined)
  assert.equal(downstreamStatus(),'等待依赖')

  applyTests(requirement,task,verification,result)
  assert.equal(acceptVerifiedTask(requirement,task),true)
  assert.equal(done(task),true)
  assert.equal(task.run.rev,task.accepted)
  assert.equal(downstreamStatus(),'可执行')
})

test('旧的变更待核对记录不阻塞已验收需求进入整体评审或归档',async t=>{
  for(const node of ['review','archive'])await t.test(node,()=>{
    const {requirement,task}=restoreWorkspace('已验收',{automatic:true,accepted:true})
    requirement.flow.current=node
    assert.equal(nextDeliveryNode(requirement),node)
    task.accepted=undefined
    assert.equal(nextDeliveryNode(requirement),undefined)
  })
})
