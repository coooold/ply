import {planningStep} from './flowDefinition.ts'
import {requestPlanPath,requestPlanReferences,savedPlan} from './planFiles.ts'
import {projectGuidance,soloKnowledge} from './automation.ts'
import {label,type ChatContextReference,type Request,type SoloChat,type Task,type Workspace} from './workflow.ts'

export function soloContext(w:Workspace,solo:SoloChat):ChatContextReference[]{
  return soloKnowledge(w,solo).map(item=>({kind:'项目知识',label:item.project}))
}

export function executionContext(w:Workspace,request:Request,subject:Task|string,inlinePlans=false):ChatContextReference[]{
  const node=typeof subject==='string'
  const {knowledge,contracts}=projectGuidance(w,request,node?undefined:subject)
  const guidance:ChatContextReference[]=[
    ...knowledge.map(item=>({kind:'项目知识' as const,label:item.project})),
    ...contracts.map(item=>({kind:'接口约定' as const,label:item.name}))
  ]
  const step=node&&request.flow?planningStep(request.flow.definition,subject):undefined
  const plans:ChatContextReference[]=step?step.upstream.flatMap(document=>{
    const plan=savedPlan(request,document)
    return plan?[{kind:'方案',label:plan.label,path:plan.path,version:plan.version}]:[]
  }):
    node||inlinePlans?
    request.tasks.filter(task=>task.kind==='设计').flatMap(task=>task.files.map(file=>({
      kind:'方案',label:task.name,path:(node?requestPlanPath(request,file.path)?.path:undefined)??file.path,version:task.rev
    }))):
    (requestPlanReferences(request)??[]).map(plan=>({
      kind:'方案',label:plan.document==='product'?'产品方案':'技术方案',path:plan.path
    }))
  if(typeof subject!=='string')return [...plans,...guidance,...subject.deps.flatMap(id=>{
    const dependency=request.tasks.find(task=>task.id===id)
    return dependency?[{kind:'上游成果' as const,label:label(dependency),version:dependency.rev}]:[]
  })]
  return [...plans,...guidance,...(request.flow?.definition.nodes??[]).flatMap(item=>
    request.flow?.results[item.id]?[{kind:'上游成果' as const,label:item.title}]:[])]
}
