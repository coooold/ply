import {requestPlanPath,requestPlanReferences} from './planFiles.ts'
import {label,type ChatContextReference,type Request,type Task} from './workflow.ts'

export function executionContext(request:Request,subject:Task|string,inlinePlans=false):ChatContextReference[]{
  const node=typeof subject==='string'
  const plans:ChatContextReference[]=node||inlinePlans?
    request.tasks.filter(task=>task.kind==='设计').flatMap(task=>task.files.map(file=>({
      kind:'方案',label:task.name,path:(node?requestPlanPath(request,file.path)?.path:undefined)??file.path,version:task.rev
    }))):
    (requestPlanReferences(request)??[]).map(plan=>({
      kind:'方案',label:plan.document==='product'?'产品方案':'技术方案',path:plan.path
    }))
  if(typeof subject!=='string')return [...plans,...subject.deps.flatMap(id=>{
    const dependency=request.tasks.find(task=>task.id===id)
    return dependency?[{kind:'上游成果' as const,label:label(dependency),version:dependency.rev}]:[]
  })]
  return [...plans,...(request.flow?.definition.nodes??[]).flatMap(item=>
    request.flow?.results[item.id]?[{kind:'上游成果' as const,label:item.title}]:[])]
}
