import {updatePlanDocument} from '../domain/planChanges.ts'
import {requestHandoffPath,requestPlanFile,requestPlanPath,requestPlanReferences} from '../domain/planFiles.ts'
import {handoffText} from './agentHandoff.ts'
import {checkInvalidation,type EditorTab,type Request,type Source,type Task} from '../domain/workflow.ts'
import {flush} from '../platform/persistence.ts'
import {readPlan,writePlan} from '../platform/planStorage.ts'

type Edit=(action:()=>void)=>boolean
type PlanChange={source:Source,before:Source,text:string}
const conflict='方案文件已变化，已保留当前草稿。'

// Disk restore, manual save, and node completion share one queue per requirement.
const operations=new WeakMap<Request,Promise<void>>()
function queue(r:Request,action:()=>Promise<void>){
  const pending=(operations.get(r)??Promise.resolve()).catch(()=>{}).then(action)
  operations.set(r,pending)
  return pending
}

const restores=new WeakMap<Request,{root:string,pending:Promise<void>}>()
export function syncPlans(r:Request,edit:Edit){
  const root=r.primaryRoot??r.projectRoots?.[0]
  if(!root||r.needsPlan)return Promise.resolve()
  const current=restores.get(r)
  if(current?.root===root)return current.pending
  const pending=queue(r,()=>restore(r,root,edit)).finally(()=>{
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
    const current=()=>task.files.includes(source)&&source.text===before&&requestPlanPath(r,source.path)?.root===root
    if(!current())continue
    const disk=await readPlan(r,root,path)
    if(!current())continue
    const saved=disk??await writePlan(r,root,path,before,null)
    if(!current()||saved.text===before&&saved.head===source.head&&saved.branch===source.branch)continue
    edit(()=>{
      updatePlanDocument(r,task,source,saved.text)
      source.head=saved.head
      source.branch=saved.branch
    })
  }
}

async function save(r:Request,changes:PlanChange[],check:()=>void,apply:()=>void){
  const written:{root:string,path:string,before:string,saved:Source}[]=[]
  try{
    await flush()
    for(const {source,before,text} of changes){
      check()
      const handoff=requestHandoffPath(r)
      const location=handoff?.path===source.path?handoff:requestPlanPath(r,source.path)
      if(!location?.root)continue
      const {root,path}=location
      const disk=await readPlan(r,root,path)
      check()
      if(disk?.text===text)continue
      if((disk&&disk.text!==before.text)||source.text!==before.text||
        (before.head!==undefined&&disk?.head!==before.head)||
        (before.branch!==undefined&&disk?.branch!==before.branch))throw Error(conflict)
      const saved=await writePlan(r,root,path,text,disk)
      written.push({root,path,before:before.text,saved})
    }
    check()
    apply()
  }catch(error){
    // Reverse successful writes only while the on-disk version is still ours.
    for(const {root,path,before,saved} of written.reverse()){
      try{await writePlan(r,root,path,before,saved)}
      catch(rollback){throw Error(String(error)+'\n方案文件恢复失败 · '+String(rollback))}
    }
    throw error
  }
}

export function savePlanDraft(r:Request,task:Task,source:Source,tab:EditorTab,before:Source,text:string,edit:Edit){
  const original=tab.original
  const target=requestPlanPath(r,source.path)
  const check=()=>{
    const location=requestPlanPath(r,source.path)
    if(!task.files.includes(source)||source.text!==before.text||tab.original!==original||
      tab.draft!==text||!location?.root||location.root!==target?.root||location.path!==target.path)throw Error(conflict)
    checkInvalidation(r,task)
  }
  return queue(r,()=>save(r,[{source,before,text}],check,()=>{
    if(!edit(()=>{
      updatePlanDocument(r,task,source,text)
      delete tab.original
      delete tab.draft
    }))throw Error(conflict)
  }))
}

export function saveNodePlans(r:Request,preview:()=>Request,apply:()=>void){
  return queue(r,async()=>{
    const proposed=preview()
    const changes=(requestPlanReferences(r)??[]).flatMap(({document})=>{
      const {source}=requestPlanFile(r,document)!
      const {text}=requestPlanFile(proposed,document)!.source
      return source.text===text?[]:[{source,before:{...source},text}]
    })
    // Commit the new workflow last. A failed write rolls back the Markdown
    // and leaves the current node available for the normal Chat retry.
    const handoff=requestHandoffPath(r)
    if(handoff){
      const source={path:handoff.path,text:handoffText(r),base:''}
      changes.push({source,before:{...source},text:handoffText(proposed)})
    }
    await save(r,changes,preview,apply)
  })
}
