import {LocalizedError} from '../i18n/messages.ts'
import type {Request,Task} from './workflow.ts'

function orderedPlanTasks(r:Request){
  const tasks=r.tasks.filter(task=>task.kind==='开发')
  if(!r.planOrder)return tasks
  const ranks=new Map(r.planOrder.map((id,index)=>[id,index]))
  return tasks.sort((a,b)=>(ranks.get(a.id)??ranks.size)-(ranks.get(b.id)??ranks.size))
}

export function planChildren(r:Request,parentId?:number):Task[]{
  return orderedPlanTasks(r).filter(task=>task.parentId===parentId)
}

export function planChildrenByParent(r:Request):Map<number|undefined,Task[]>{
  const groups=new Map<number|undefined,Task[]>()
  for(const task of orderedPlanTasks(r)){
    const siblings=groups.get(task.parentId)
    if(siblings)siblings.push(task)
    else groups.set(task.parentId,[task])
  }
  return groups
}

type PlanRootEntry={task:Task}|{group:string,tasks:Task[]}
export const planGroupKey=(name:string)=>'plan-group:'+name

export function planRootEntries(roots:readonly Task[]):PlanRootEntry[]{
  const entries:PlanRootEntry[]=[]
  const groups=new Map<string,Task[]>()
  for(const task of roots){
    if(!task.group){entries.push({task});continue}
    const tasks=groups.get(task.group)
    if(tasks)tasks.push(task)
    else{
      const tasks=[task]
      groups.set(task.group,tasks)
      entries.push({group:task.group,tasks})
    }
  }
  return entries
}

export function revealPlanTask(r:Request,task:Task){
  if(!r.collapsedBranches?.length)return
  const ancestors=new Set<string>()
  let root=task
  while(root.parentId!==undefined){
    const parent=r.tasks.find(parent=>parent.id===root.parentId)
    if(!parent||ancestors.has('plan:'+parent.id))break
    ancestors.add('plan:'+parent.id)
    root=parent
  }
  if(root.group)ancestors.add(planGroupKey(root.group))
  r.collapsedBranches=r.collapsedBranches.filter(key=>!ancestors.has(key))
}

function setLocation(task:Task,parentId?:number,group?:string){
  if(parentId===undefined)delete task.parentId
  else task.parentId=parentId
  if(group===undefined)delete task.group
  else task.group=group
}

function requirePlanTask(r:Request,task:Task){
  if(task.kind!=='开发'||!r.tasks.includes(task))throw new LocalizedError('chat.flow.missingPlanTask')
}

export function movePlanTask(r:Request,task:Task,target:Task,position:'before'|'after'|'inside'){
  requirePlanTask(r,task)
  requirePlanTask(r,target)
  if(task===target)return

  const parentId=position==='inside'?target.id:target.parentId
  for(let ancestor=parentId;ancestor!==undefined;){
    if(ancestor===task.id)throw new LocalizedError('chat.flow.moveBelowDescendant')
    ancestor=r.tasks.find(item=>item.id===ancestor)?.parentId
  }

  const ordered=orderedPlanTasks(r).filter(item=>item!==task)
  const anchor=position==='inside'?(ordered.filter(item=>item.parentId===target.id).at(-1)??target):target
  const index=ordered.indexOf(anchor)+(position==='before'?0:1)
  ordered.splice(index,0,task)
  setLocation(task,parentId,parentId===undefined?target.group:undefined)
  r.planOrder=ordered.map(item=>item.id)
  if(position==='inside'||task.group)revealPlanTask(r,task)
}

export function removePlanTask(r:Request,task:Task){
  requirePlanTask(r,task)
  const ordered=orderedPlanTasks(r)
  const children=ordered.filter(item=>item.parentId===task.id)
  const order=ordered.filter(item=>item.parentId!==task.id)
  order.splice(order.indexOf(task),1,...children)

  r.lastTaskId=Math.max(r.lastTaskId??0,task.id)
  r.tasks.splice(r.tasks.indexOf(task),1)
  if(r.contracts)r.contracts=r.contracts.filter(c=>c.provider!==task.id).map(c=>({
    ...c,consumers:c.consumers.filter(id=>id!==task.id)
  })).filter(c=>c.consumers.length)
  r.planOrder=order.map(item=>item.id)
  for(const child of children)setLocation(child,task.parentId,task.group)

  for(const item of r.tasks){
    if(item.deps.includes(task.id))item.deps=item.deps.filter(id=>id!==task.id)
  }
  if(r.collapsedBranches)r.collapsedBranches=r.collapsedBranches.filter(key=>key!=='plan:'+task.id)
  if(r.selected===task.id){
    const parent=r.tasks.find(item=>item.id===task.parentId)
    const replacement=children[0]??parent??order[0]??r.tasks.find(item=>item.kind==='设计')??r.tasks[0]
    r.selected=replacement?.id??0
    if(replacement)revealPlanTask(r,replacement)
  }
}
