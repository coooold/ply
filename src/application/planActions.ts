import {updatePlanDocument} from '../domain/planChanges.ts'
import {archived} from '../domain/flowDefinition.ts'
import {planDocument,requestPlanFile,requestPlanPath,requestPlanReferences,submittedPlan} from '../domain/planFiles.ts'
import type {Request,Source,Task} from '../domain/workflow.ts'
import {flush} from '../platform/persistence.ts'
import {queuePlanOperation,readPlan,writePlan} from '../platform/planStorage.ts'

type Edit=(action:()=>void)=>boolean
// Ignore stale disk reads while the latest in-memory edit is waiting to write.
const manualWrites=new WeakMap<Source,Promise<void>>()

// Read the latest project text once per turn. Future nodes have no file yet.
export function syncPlans(r:Request,edit:Edit){
  const root=r.primaryRoot??r.projectRoots?.[0]
  if(!root)return Promise.resolve()
  return queuePlanOperation(r,async()=>{
    const active=r.flow?.definition.nodes.find(node=>node.id===r.flow?.current)?.document
    for(const {document,path} of requestPlanReferences(r)??[]){
      const submitted=submittedPlan(r,document)
      if(!submitted&&(!active||planDocument(active)!==document))continue
      const {source,task}=requestPlanFile(r,document)!
      if(manualWrites.has(source))continue
      const disk=await readPlan(r,root,path)
      if(manualWrites.has(source))continue
      if(!disk){
        if(submitted&&!archived(r.flow))await writePlan(r,root,path,source.text,null)
      }else{
        if(disk.path!==path&&!archived(r.flow))await writePlan(r,root,path,disk.text,disk)
        if(disk.text!==source.text)edit(()=>updatePlanDocument(r,task,source,disk.text))
      }
    }
  })
}

// The latest save wins. Use the current disk text as the native write baseline.
async function store(r:Request,root:string,path:string,text:string,check:()=>void){
  const disk=await readPlan(r,root,path)
  check()
  if(disk?.text!==text||disk.path!==path)await writePlan(r,root,path,text,disk)
}

export function savePlan(r:Request,task:Task,source:Source,text:string,edit:Edit){
  if(text===source.text||!edit(()=>updatePlanDocument(r,task,source,text)))return Promise.resolve()
  const target=requestPlanPath(r,source.path)
  if(!target?.root)return flush()
  const {root,path}=target
  const current=()=>manualWrites.get(source)===pending&&source.text===text
  const pending=queuePlanOperation(r,async()=>{
    if(!current())return
    const disk=await readPlan(r,root,path)
    if(current()&&(disk?.text!==text||disk.path!==path))await writePlan(r,root,path,text,disk)
    await flush()
  }).finally(()=>{if(manualWrites.get(source)===pending)manualWrites.delete(source)})
  manualWrites.set(source,pending)
  return pending
}

export function saveNodePlans(r:Request,proposed:Request,check:()=>void){
  const root=r.primaryRoot??r.projectRoots?.[0]
  if(!root)return Promise.resolve()
  return queuePlanOperation(r,async()=>{
    for(const {document,path} of requestPlanReferences(r)??[]){
      const {source}=requestPlanFile(r,document)!
      const {text}=requestPlanFile(proposed,document)!.source
      if(text!==source.text||!submittedPlan(r,document)&&submittedPlan(proposed,document))
        await store(r,root,path,text,check)
    }
  })
}
