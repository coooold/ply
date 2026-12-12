import {requestPlanFile,requestPlanPath,requestPlanReferences} from '../domain/planFiles.ts'
import {invalidate,type Request,type Source,type Task} from '../domain/workflow.ts'
import {readPlanFile,writePlanFile} from './projects'
import {flush} from './persistence'

type Edit=(action:()=>void)=>boolean
const branch=(r:Request,root:string)=>r.gitFlow?.workspaces.find(p=>p.workspaceRoot===root)?.branch

// Keep the workflow's logical document name while the editor uses the project path.
export function updatePlan(r:Request,task:Task,source:Source,text:string){
  if(source.text===text)return
  invalidate(r,task)
  source.base=source.text
  source.text=text
  const path=requestPlanPath(r,source.path)
  for(const d of r.documents??[]){
    if((!d.root&&d.path===source.path&&(d.name===task.project||d.name==='需求文档'))||
      (path&&d.root===path.root&&d.path===path.path)){
      Object.assign(d.source,{base:source.base,text})
    }
  }
}

async function read(r:Request,root:string,path:string){
  const disk=await readPlanFile(root,path)
  const expected=branch(r,root)
  if(disk&&expected&&expected!==disk.branch)throw Error('当前分支与需求不符。请切回 '+expected+' 后刷新项目。')
  return disk
}

// Coalesce restores triggered by project loading and reopening the same requirement.
const restores=new WeakMap<Request,{root:string,pending:Promise<void>}>()
export function syncPlans(r:Request,edit:Edit){
  const root=r.primaryRoot??r.projectRoots?.[0]
  if(!root||r.needsPlan)return Promise.resolve()
  const current=restores.get(r)
  if(current?.root===root)return current.pending
  const pending=restore(r,root,edit).finally(()=>{
    if(restores.get(r)?.pending===pending)restores.delete(r)
  })
  restores.set(r,{root,pending})
  return pending
}

async function restore(r:Request,root:string,edit:Edit){
  await flush()
  for(const {document,path} of requestPlanReferences(r)??[]){
    const {source,task}=requestPlanFile(r,document)!
    const before=source.text
    const disk=await read(r,root,path)
    if(requestPlanPath(r,source.path)?.root!==root||source.text!==before)continue
    const saved=disk??await writePlanFile(root,path,before,null,branch(r,root))
    if(requestPlanPath(r,source.path)?.root!==root||source.text!==before)continue
    source.head=saved.head
    source.branch=saved.branch
    if(disk&&disk.text!==before){
      edit(()=>updatePlan(r,task,source,disk.text))
    }
  }
}

export async function savePlan(r:Request,source:Source,text:string){
  const location=requestPlanPath(r,source.path)
  if(!location?.root)return
  const {root,path}=location
  const before=source.text
  await restores.get(r)?.pending
  await flush()
  const disk=await read(r,root,path)
  if(disk?.text===text)return
  if((disk&&disk.text!==before)||source.text!==before||
    (source.head!==undefined&&disk?.head!==source.head)||
    (source.branch!==undefined&&disk?.branch!==source.branch))
    throw Error('方案文件已变化，已保留当前草稿。')
  await writePlanFile(root,path,text,disk,branch(r,root))
}

// Validate the complete reply before touching disk. A failed write must not advance the node.
export async function saveNodePlans(r:Request,preview:Request){
  for(const {document} of requestPlanReferences(r)??[]){
    const {source}=requestPlanFile(r,document)!
    const next=requestPlanFile(preview,document)!.source
    if(source.text!==next.text)await savePlan(r,source,next.text)
  }
}
