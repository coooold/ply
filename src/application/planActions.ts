import {updatePlanDocument} from '../domain/planChanges.ts'
import {archived} from '../domain/flowDefinition.ts'
import {planDocument,requestPlanFile,requestPlanPath,requestPlanReferences,submittedPlan} from '../domain/planFiles.ts'
import {checkInvalidation,type EditorTab,type Request,type Source,type Task} from '../domain/workflow.ts'
import {flush} from '../platform/persistence.ts'
import {queuePlanOperation,readPlan,writePlan} from '../platform/planStorage.ts'

type Edit=(action:()=>void)=>boolean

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
      const disk=await readPlan(r,root,path)
      if(!disk){
        if(submitted&&!archived(r.flow))await writePlan(r,root,path,source.text,null)
      }else if(disk.text!==source.text){
        edit(()=>updatePlanDocument(r,task,source,disk.text))
      }
    }
  })
}

// The latest save wins. Use the current disk text as the native write baseline.
async function store(r:Request,root:string,path:string,text:string,check:()=>void){
  const disk=await readPlan(r,root,path)
  check()
  if(disk?.text!==text)await writePlan(r,root,path,text,disk)
}

export function savePlanDraft(r:Request,task:Task,source:Source,tab:EditorTab,text:string,edit:Edit){
  return queuePlanOperation(r,async()=>{
    const target=requestPlanPath(r,source.path)
    const check=()=>{
      if(tab.draft!==text||!task.files.includes(source))throw Error('方案草稿已更新。')
      checkInvalidation(r,task)
    }
    if(target?.root)await store(r,target.root,target.path,text,check)
    check()
    edit(()=>{
      updatePlanDocument(r,task,source,text)
      delete tab.original
      delete tab.draft
    })
    await flush()
  })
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
