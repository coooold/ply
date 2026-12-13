import {requestHandoffPath,requestPlanFile,requestPlanReferences} from '../domain/planFiles.ts'
import {handoffWorkflow,type HandoffWorkflow} from '../domain/requestFlow.ts'
import type {Request} from '../domain/workflow.ts'
import {flush} from '../platform/persistence.ts'
import {readPlan,writePlan} from '../platform/planStorage.ts'

const operations=new WeakMap<Request,Promise<unknown>>()

export function handoffText(request:Request){
  return JSON.stringify({schema:1,requirementId:request.id,workflow:handoffWorkflow(request)})
}

function sync<T>(request:Request,read:(source:{root:string,path:string,text:string})=>Promise<T>){
  // Parallel tasks share the main project's handoff. Queue the snapshot and its read-back as one operation.
  const pending=(operations.get(request)??Promise.resolve()).catch(()=>{}).then(async()=>{
    const location=requestHandoffPath(request)
    if(!location)return
    const {root,path}=location
    await flush()
    const disk=await readPlan(request,root,path)
    // Runtime state comes from validated workflow actions. The separate Markdown plans are editable on disk.
    const text=handoffText(request)
    if(disk?.text!==text)await writePlan(request,root,path,text,disk)
    return read({root,path,text})
  })
  operations.set(request,pending)
  return pending
}

export function persistAgentHandoff(request:Request){
  return sync(request,async()=>{})
}

export function loadAgentHandoff(request:Request){
  return sync(request,async({root,path,text})=>{
    const disk=await readPlan(request,root,path)
    if(disk?.text!==text)throw Error('需求交接文件已变化，请重试。')
    const {workflow}=JSON.parse(disk.text) as {workflow:HandoffWorkflow}
    const plans=[]
    for(const plan of requestPlanReferences(request)??[]){
      const source=await readPlan(request,root,plan.path)
      if(!source&&!request.needsPlan)throw Error('找不到需求方案 '+plan.path)
      if(source&&!request.needsPlan&&source.text!==requestPlanFile(request,plan.document)?.source.text)
        throw Error('方案文件已变化，请重试：'+plan.path)
      if(source)plans.push({...plan,text:source.text})
    }
    const byPath=new Map(plans.map(plan=>[plan.path,plan.text]))
    for(const [node,path] of Object.entries(workflow.resultFiles)){
      const text=byPath.get(path)
      if(text===undefined)throw Error('找不到节点交接方案 '+path)
      workflow.results[node]=text
    }
    for(const task of workflow.tasks)if(task.kind==='设计')
      for(const file of task.files){
        file.text=byPath.get(file.path)
        file.base??=file.text
      }
    return {path,workflow,plans}
  })
}
