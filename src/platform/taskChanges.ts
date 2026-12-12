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
}

export async function snapshot(root:string):Promise<FileChange[]>{
  return invoke<FileChange[]>('snapshot_task_changes',{root})
}

export async function commitFiles(root:string,message:string,files:FileChange[]):Promise<string>{
  return invoke<string>('commit_task_changes',{root,message,files})
}
