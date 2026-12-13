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

export async function snapshot(root:string,checkpoint=false):Promise<FileChange[]>{
  return invoke<FileChange[]>('snapshot_task_changes',checkpoint?{root,checkpoint}:{root})
}

export function restoreCheckpoint(files:import('../domain/checkpoints.ts').CheckpointFile[]){
  return invoke<void>('restore_task_checkpoint',{files})
}

export async function commitFiles(root:string,message:string,files:FileChange[],delivery=false):Promise<string>{
  return invoke<string>('commit_task_changes',{root,message,files,...(delivery?{delivery}:{})})
}
