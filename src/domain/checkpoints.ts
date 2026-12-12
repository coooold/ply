import type {FileChange} from '../platform/taskChanges.ts'
import {attributeChanges} from './taskRuns.ts'
import {invalidate,type Request,type Task,type TaskChange} from './workflow.ts'

type RoundFile=Pick<FileChange,'root'|'path'>&{before?:FileChange,after?:FileChange}
export type TaskCheckpoint={id:string,title:string,at:string,version:number,files:RoundFile[],restoredAt?:string}
type FileState={present:boolean,text:string,version?:string,bytes?:string,fromHead?:boolean,binary?:boolean}
export type CheckpointFile=Pick<FileChange,'root'|'path'|'head'|'branch'>&{expected:FileState,restore:FileState}

const key=({root,path}:Pick<FileChange,'root'|'path'>)=>JSON.stringify([root,path])
const entry=(file:RoundFile)=>(file.after??file.before)!
const abbreviatedVersion=(version:string)=>[version.split(':')[0],version.split(':').at(-1)].join(':')

function state(change:FileChange|undefined,other:FileChange):FileState{
  if(change)return {present:change.status!=='deleted',text:change.after,version:change.afterVersion,bytes:change.afterBytes,binary:change.binary}
  return {present:other.status!=='added',text:other.before,version:other.beforeVersion,fromHead:true,binary:other.binary}
}

function same(a:FileState,b:FileState){
  if(a.present!==b.present)return false
  if(!a.present)return true
  if(a.version&&b.version)return abbreviatedVersion(a.version)===abbreviatedVersion(b.version)
  return !a.binary&&!b.binary&&a.text===b.text
}

function sameCheckout(a:FileChange,b:FileChange){return a.head===b.head&&a.branch===b.branch}

export function recordCheckpoint(task:Task,before:FileChange[],after:FileChange[],title:string){
  const earlier=new Map(before.map(file=>[key(file),file]))
  const later=new Map(after.map(file=>[key(file),file]))
  const files:RoundFile[]=[]
  for(const id of new Set([...earlier.keys(),...later.keys()])){
    const from=earlier.get(id),to=later.get(id)
    const file=(from??to)!
    if(from&&to&&!sameCheckout(from,to))continue
    if(!same(state(from,file),state(to,file)))files.push({root:file.root,path:file.path,before:from,after:to})
  }
  if(files.length)(task.changeCheckpoints??=[]).push({id:crypto.randomUUID(),title:title.trim().split(/\r?\n/)[0].slice(0,96),
    at:new Date().toISOString(),version:task.rev,files})
}

export function checkpointDiff(checkpoint:TaskCheckpoint):TaskChange[]{
  return checkpoint.files.map(file=>{
    const sample=entry(file)
    const from=state(file.before,sample),to=state(file.after,sample)
    return {root:file.root,path:file.path,head:sample.head,branch:sample.branch,base:sample.before,
      before:from.text,after:to.text,binary:from.binary||to.binary,status:!from.present?'added':!to.present?'deleted':'modified'}
  })
}

export function checkpointRestore(task:Task,id:string){
  const history=task.changeCheckpoints??[]
  const selected=history.find(round=>round.id===id)
  if(!selected||selected.restoredAt)throw Error('此轮次已恢复，请选择其他轮次。')
  const rounds=history.slice(history.indexOf(selected)).filter(round=>!round.restoredAt)
  const paths=new Map<string,{first:RoundFile,last:RoundFile}>()
  for(const round of rounds)for(const file of round.files){
    const id=key(file),prior=paths.get(id)
    if(prior){
      const previous=entry(prior.last),next=entry(file)
      if(!sameCheckout(previous,next)||!same(state(prior.last.after,previous),state(file.before,next)))
        throw Error(`${file.path} 在执行轮次之间另有改动，无法恢复。`)
      prior.last=file
    }else paths.set(id,{first:file,last:file})
  }
  const files:CheckpointFile[]=[], before:FileChange[]=[],after:FileChange[]=[]
  for(const {first,last} of paths.values()){
    const sample=entry(last)
    const restore=state(first.before,entry(first)),expected=state(last.after,sample)
    if(last.after)before.push(last.after)
    if(first.before)after.push(first.before)
    files.push({root:last.root,path:last.path,head:sample.head,branch:sample.branch,expected,restore})
  }
  return {rounds,files,before,after}
}

export function finishCheckpointRestore(request:Request,task:Task,plan:ReturnType<typeof checkpointRestore>){
  const plain=({afterBytes:_bytes,...file}:FileChange)=>file
  if(!attributeChanges(request,task,plan.before.map(plain),plan.after.map(plain)))invalidate(request,task)
  const now=new Date().toISOString()
  for(const round of plan.rounds)round.restoredAt=now
  delete task.changesError
}
