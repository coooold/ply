import type {Request,Task} from './workflow.ts'

export type FlowStep =
  | {kind:'task',task:Task}
  | {kind:'parallel',key:string,branches:FlowStep[][]}
  | {kind:'cross',tasks:Task[]}

// A serial boundary is valid only when every exit on the left directly
// precedes every entry on the right. This also handles unequal branch lengths.
export function taskDependencyTree(tasks:Task[]):FlowStep[]{
  const byId=new Map(tasks.map(t=>[t.id,t]))
  const parents=new Map(tasks.map(t=>[t.id,new Set(t.deps.filter(id=>byId.has(id)))]))
  const children=new Map(tasks.map(t=>[t.id,[] as number[]]))
  for(const [id,deps] of parents)for(const dep of deps)children.get(dep)!.push(id)

  function sequence(ids:number[]):FlowStep[]{
    if(ids.length===1)return [{kind:'task',task:byId.get(ids[0])!}]
    const scope=new Set(ids), pending=new Map<number,number>()
    const entries=new Set<number>(), exits=new Set<number>()
    for(const id of ids){
      let count=0
      for(const dep of parents.get(id)!)if(scope.has(dep))count++
      pending.set(id,count)
      if(!count)entries.add(id)
    }
    const steps:FlowStep[]=[]
    let segment:number[]=[]
    while(entries.size){
      const id=entries.values().next().value!
      entries.delete(id)
      segment.push(id)
      exits.add(id)
      for(const dep of parents.get(id)!)exits.delete(dep)
      for(const child of children.get(id)!){
        if(!scope.has(child))continue
        const count=pending.get(child)!-1
        pending.set(child,count)
        if(!count)entries.add(child)
      }
      if(entries.size&&!isBoundary(entries,exits))continue
      if(segment.length===1)steps.push({kind:'task',task:byId.get(id)!})
      else steps.push(split(segment))
      exits.clear()
      segment=[]
    }
    // Preserve malformed legacy rows without manufacturing a dependency order.
    const blocked=ids.filter(id=>pending.get(id)!>0)
    if(blocked.length)steps.push({kind:'cross',tasks:blocked.map(id=>byId.get(id)!)})
    return steps
  }

  function isBoundary(entries:Set<number>,exits:Set<number>){
    for(const id of entries){
      const deps=parents.get(id)!
      if(deps.size<exits.size)return false
      for(const exit of exits)if(!deps.has(exit))return false
    }
    return true
  }

  function split(ids:number[]):FlowStep{
    // Disconnected components between serial boundaries are independent.
    const unseen=new Set(ids), groups:number[][]=[]
    for(const start of ids){
      if(!unseen.delete(start))continue
      const group=[start]
      for(const id of group){
        for(const next of children.get(id)!)if(unseen.delete(next))group.push(next)
        for(const prev of parents.get(id)!)if(unseen.delete(prev))group.push(prev)
      }
      groups.push(group)
    }
    if(groups.length===1)return {kind:'cross',tasks:ids.map(id=>byId.get(id)!)}
    return {kind:'parallel',key:groups.map(g=>g[0]).join(','),branches:groups.map(sequence)}
  }
  return sequence(tasks.map(t=>t.id))
}

export function branchPath(steps:FlowStep[],id:number):string[]|undefined{
  for(const step of steps){
    if(step.kind==='parallel'){
      for(const branch of step.branches){
        const path=branchPath(branch,id)
        if(path)return [step.key,...path]
      }
    }else if(step.kind==='task'?step.task.id===id:step.tasks.some(t=>t.id===id))return []
  }
}

export function revealTaskInDependencyTree(request:Request,taskId:number){
  if(!request.collapsedBranches?.length)return
  const visible=new Set(branchPath(taskDependencyTree(request.tasks),taskId))
  request.collapsedBranches=request.collapsedBranches.filter(key=>!visible.has(key))
}
