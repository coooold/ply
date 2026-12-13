import {requestThreads} from './directories.ts'
import {matchesVersion} from './automation.ts'
import type {FileChange} from '../platform/taskChanges.ts'
import {flowOf,nodeCapability} from './requestFlow.ts'
import {advance,done,incomplete,thread,waiting,type Request,type Task,type TaskChange} from './workflow.ts'

// A new automatic request already has both design documents from the planning call.
// Move the workflow forward with those deliverables, without inventing task test results.
export function nextDeliveryNode(r:Request){
  if(!r.autoDeliver||r.paused||r.needsPlan||r.planError||!r.primaryRoot)return
  const flow=r.flow
  if(!flow?.current||r.tasks.some(t=>t.draft||t.changesError)||
    requestThreads(r).some(c=>c.pending||c.active||c.hold||c.interrupted||c.awaitingReply||c.queue?.length))return
  const id=flow.current
  if(id==='product'){
    if(r.tasks.slice(0,2).some(t=>t.kind!=='设计'||incomplete(t))||
      flow.sessions.product?.messages.some(message=>!message.planning))return
    return 'plan'
  }
  if(id!=='plan'&&id!=='review'&&id!=='archive')return
  if(flow.sessions[id]?.deliveryScheduled??flow.sessions[id]?.messages.length)return
  const tasks=r.tasks.filter(t=>t.kind!=='设计')
  if(id!=='plan'&&(!tasks.length||!tasks.every(done)))return
  return id
}

// Several dependent tasks may successively change one file before the delivery commit.
export function staleDeliveryFile(r:Request,files:FileChange[],heads=new Map<string,string>()){
  const latest=new Map<string,{task:Task,change:TaskChange}>()
  const commits=new Map(r.tasks.filter(done).flatMap(t=>t.changeCommits??[])
    .sort((a,b)=>a.at.localeCompare(b.at)).map(c=>[c.root,c.hash]))
  for(const task of r.tasks.filter(done).sort((a,b)=>(a.run?.at??'').localeCompare(b.run?.at??''))){
    for(const change of task.changes??[])latest.set(JSON.stringify([change.root,change.path]),{task,change})
  }
  for(const {task,change} of latest.values()){
    const {root,path,commit}=change
    if(commit){
      if(heads.get(root)!==(commits.get(root)??commit)||files.some(f=>f.root===root&&f.path===path))return {task,path}
    }else if(!matchesVersion({...task,changes:[change]},files))return {task,path}
  }
}
export function prepareDeliveryNode(r:Request,id:string){
  const flow=flowOf(r)
  if(id==='plan'&&flow.current==='product'){
    for(const [i,node] of ['product','technical'].entries()){
      const summary=r.tasks[i].files[0].text
      nodeCapability(r,node).execute([{name:'advance_node',arguments:{summary}}])
    }
  }
  const channel=flow.sessions[id]??={...thread(r.talk.agent),model:r.talk.model}
  channel.deliveryScheduled=true
  const text=id==='plan'?'依据已保存的两份方案，用 create_tasks 拆解并安排开发。只创建实际需要修改项目文件、可独立验收的任务。简单需求只需一个任务。deps 仅引用真实依赖的开发任务编号，设计文档已提供。完成后调用 advance_node。':
    id==='review'?'对照需求、实际代码和任务的审查测试记录，完成整体评审。通过后调用 advance_node，有阻塞请指出任务、文件和具体原因。':
    '核对交付内容、版本和测试证据，完成需求归档并调用 advance_node。'
  return {channel,text}
}

export function acceptVerifiedTask(r:Request,t:Task){
  if(!r.autoDeliver||r.paused||t.phase!=='验收'||t.draft||t.talk.pending||t.talk.hold||
    t.talk.queue?.length||t.changesError||waiting(r,t).length||!t.changes?.length||
    t.review!==t.rev||t.test!==t.rev||!t.evidence?.trim()||t.run?.rev!==t.rev||!t.run.passed||
    !t.qualityLog?.some(line=>line.stage==='审查'&&line.rev===t.rev&&line.passed))return false
  advance(r,t)
  return true
}
