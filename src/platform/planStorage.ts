import type {Request,Source} from '../domain/workflow.ts'
import {invoke} from './persistence.ts'

const operations=new WeakMap<Request,Promise<unknown>>()
export function queuePlanOperation<T>(request:Request,action:()=>Promise<T>){
  const pending=(operations.get(request)??Promise.resolve()).catch(()=>{}).then(action)
  operations.set(request,pending)
  return pending
}

const branch=(r:Request,root:string)=>r.gitFlow?.workspaces.find(p=>p.workspaceRoot===root)?.branch

export async function readPlan(r:Request,root:string,path:string){
  const disk=await invoke<Source|null>('read_plan_file',{root,path})
  const expected=branch(r,root)
  if(disk&&expected&&expected!==disk.branch)throw Error('当前分支与需求不符。请切回 '+expected+' 后刷新项目。')
  return disk
}

export function writePlan(r:Request,root:string,path:string,text:string,expected:Source|null){
  return invoke<Source>('write_plan_file',{
    root,path,text,branch:expected?.branch??branch(r,root),
    expected:expected?{text:expected.text,head:expected.head??''}:null
  })
}
