import {requestHandoffPath,requestPlanFile,requestPlanReferences,savedPlan} from '../domain/planFiles.ts'
import {handoffWorkflow,type HandoffWorkflow} from '../domain/requestFlow.ts'
import {archived} from '../domain/flowDefinition.ts'
import type {Request} from '../domain/workflow.ts'
import {flush} from '../platform/persistence.ts'
import {queuePlanOperation,readPlan,writePlan} from '../platform/planStorage.ts'

export function handoffText(request:Request){
  return JSON.stringify({schema:1,requirementId:request.id,workflow:handoffWorkflow(request)})
}

export function persistAgentHandoff(request:Request,check:()=>void=()=>{}){
  return queuePlanOperation(request,async()=>{
    const location=requestHandoffPath(request)
    if(!location)return
    await flush()
    const {root,path}=location
    const disk=await readPlan(request,root,path)
    check()
    if(archived(request.flow))return disk?{path:disk.path,text:disk.text}:undefined
    const text=handoffText(request)
    if(disk?.text!==text||disk.path!==path)await writePlan(request,root,path,text,disk)
    return {path,text}
  })
}

export async function loadAgentHandoff(request:Request){
  const saved=await persistAgentHandoff(request)
  if(!saved)return
  // syncPlans has already applied project edits. Use one snapshot for this turn.
  const {workflow}=JSON.parse(saved.text) as {workflow:HandoffWorkflow}
  const plans=(requestPlanReferences(request)??[]).flatMap(plan=>{
    const current=savedPlan(request,plan.document)
    if(!current)return []
    const {task}=requestPlanFile(request,plan.document)!
    const file=workflow.tasks.find(item=>item.id===task.id)?.files.find(item=>item.path===plan.path)
    if(file){file.text=current.text;file.base??=file.text}
    if(workflow.resultFiles[plan.document])workflow.results[plan.document]=current.text
    return [{...plan,text:current.text,version:current.version}]
  })
  return {path:saved.path,workflow,plans}
}
