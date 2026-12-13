import {invoke} from './persistence.ts'

export type FileChange={
  root:string
  path:string
  before:string
  after:string
  status:'added'|'modified'|'deleted'
  head:string
  branch?:string
  binary?:boolean
  beforeVersion?:string
  afterVersion?:string
  afterBytes?:string
}

type CommittedChange=Pick<FileChange,'root'|'path'|'branch'|'status'|'afterVersion'>&{commit?:string}
export const committedChangeKey=({root,path,commit,branch,status,afterVersion}:CommittedChange)=>
  JSON.stringify([root,path,commit,branch,status,afterVersion])

export async function readCommittedChanges(changes:readonly CommittedChange[]){
  const groups=new Map<string,Map<string,CommittedChange>>()
  for(const change of changes){
    if(!change.commit)continue
    const group=groups.get(change.root)??new Map()
    group.set(committedChangeKey(change),change)
    groups.set(change.root,group)
  }
  const verified=await Promise.all([...groups].map(async ([root,group])=>{
    const files=[...group.values()].map(({path,commit,branch,status,afterVersion})=>({path,commit,branch,status,afterVersion}))
    const results=await invoke<boolean[]>('verify_committed_task_paths',{root,files})
    return [...group.keys()].filter((_,index)=>results[index]===true)
  }))
  return new Set(verified.flat())
}

export async function snapshot(root:string,checkpoint=false):Promise<FileChange[]>{
  return invoke<FileChange[]>('snapshot_task_changes',checkpoint?{root,checkpoint}:{root})
}

export function restoreCheckpoint(files:import('../domain/checkpoints.ts').CheckpointFile[]){
  return invoke<void>('restore_task_checkpoint',{files})
}

export async function commitFiles(root:string,message:string,files:FileChange[],delivery=false):Promise<string>{
  return invoke<string>('commit_task_changes',{root,message,files,...(delivery?{delivery}:{})})
}
