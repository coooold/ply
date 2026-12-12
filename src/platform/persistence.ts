import type {ChatUsage, Workspace, Source} from '../domain/workflow.ts'
import type {Agent,AgentOptions} from '../domain/agents.ts'
import type {ImageAttachment} from '../domain/chatAttachments.ts'
import type {PstackStage} from '../domain/pstack.ts'
import type {Extensions,ExtensionSnapshot} from '../domain/extensions.ts'
import {importLegacyPlans} from '../data/legacyPlans.ts'
import {migrateRequestEditors} from '../domain/sessionEditor.ts'
import {seed,upgrade} from '../data/seed.ts'

type Invoke=<T>(command:string,args?:Record<string,unknown>)=>Promise<T>
type DesktopChannel<T>={onmessage:(event:T)=>void}
declare global { interface Window {__TAURI__?:{core:{invoke:Invoke,Channel?:new <T>()=>DesktopChannel<T>}}} }
export const invoke:Invoke=(command,args)=>{
  const bridge=window.__TAURI__?.core
  if(!bridge)return Promise.reject(Error('请从桌面应用启动 Ply2'))
  return bridge.invoke(command,args)
}
export const storageInfo=()=>invoke<[string,string,string|null]>('storage_info')
export type SessionDirectories={cwd?:string,related?:string[]}
type AskOptions=Partial<Pick<AgentOptions,'effort'|'fast'>> & {sessionId?:string,pstack?:PstackStage,images?:readonly ImageAttachment[]}
export type AgentEvent=
  | {type:'session',id:string}
  | {type:'usage',usage:ChatUsage}
  | {id:string,title:string,detail?:string,status:'running'|'done'|'failed'}
  | {type:'text',text:string}
type LiveAsk={runId:string,onEvent:(event:AgentEvent)=>void}
type LiveReply={result:{Ok:string}|{Err:string},events:[number,AgentEvent][]}
const activeAsks=new Map<string,Promise<boolean>>()

export async function ask(agent:Agent,prompt:string,model?:string,directories?:SessionDirectories,options:AskOptions={},live?:LiveAsk){
  const {images,...settings}=options
  const args={agent,prompt,...(model?{model}:{}),...(directories?{directories}:{}),...settings,
    ...(images?.length?{images:images.map(image=>image.id)}:{})}
  const Channel=window.__TAURI__?.core.Channel
  if(!live||!Channel)return invoke<string>('ask',args)

  const {runId,onEvent}=live
  if(activeAsks.has(runId))throw Error('该会话请求正在运行')
  const events=new Channel<AgentEvent | {type:'ready'}>()
  let resolveReady!:(registered:boolean)=>void
  const ready=new Promise<boolean>(resolve=>{resolveReady=resolve})
  activeAsks.set(runId,ready)
  let received=0
  events.onmessage=event=>{
    if('type' in event&&event.type==='ready')resolveReady(true)
    else{
      received++
      onEvent(event)
    }
  }
  try{
    const reply=await invoke<string | LiveReply>('ask',{...args,runId,events})
    if(typeof reply==='string')return reply
    // Larger Channel messages can still be in transit when the command reply arrives.
    for(const [index,event] of reply.events)if(index>=received)onEvent(event)
    if('Err' in reply.result)throw reply.result.Err
    return reply.result.Ok
  }finally{
    activeAsks.delete(runId)
    resolveReady(false)
    events.onmessage=()=>{}
  }
}

export async function cancelAsk(runId:string):Promise<void>{
  // A stop pressed immediately after Send must reach Rust after the run is registered.
  const ready=activeAsks.get(runId)
  if(await ready&&activeAsks.get(runId)===ready)await invoke('cancel_ask',{runId})
}
export type AgentAvailability=Record<Agent,boolean>
export const agentAvailability=()=>invoke<AgentAvailability>('agent_availability')
export const loadExtensions=()=>invoke<ExtensionSnapshot>('load_extensions')
export type PstackGuide={title:string,focus:string,skills:string[]}
export const loadPstack=()=>invoke<PstackGuide[]>('pstack_catalog')
export const saveExtensions=(expected:number,config:Extensions)=>invoke<number>('save_extensions',{expected,config})
const name='local'
let revision=0
let queue=Promise.resolve()
let failed=false
export async function flush(){
  await queue
  if(failed)throw Error('保存失败，请先导出当前内容')
}

export async function load():Promise<Workspace>{
  await flush()
  const row=await invoke<{revision:number,data:string}|null>('load',{name})
  revision=row?.revision||0
  const raw=row?.data
  const w=raw?JSON.parse(raw):seed()
  if(w.schema!==1||w.mode!==name||!Array.isArray(w.requests))throw Error('工作区数据无法读取，已停止写入')
  const workspace=upgrade(w)
  const plansChanged=await importLegacyPlans(workspace,(root,path)=>invoke<Source|null>('read_plan_file',{root,path}))
  if(migrateRequestEditors(workspace)||plansChanged){
    revision=await invoke<number>('save',{name,expected:revision,data:JSON.stringify(workspace)})
  }
  return workspace
}
export function persist(w:Workspace,report:(error:string)=>void){
  const data=JSON.stringify(w)
  queue=queue.then(async()=>{
    if(failed)return
    revision=await invoke<number>('save',{name,expected:revision,data})
  }).catch(e=>{failed=true;report(String(e))})
}
export async function importSource():Promise<Source|null>{
  return invoke<Source|null>('import_file')
}
export function exportSource(text:string){
  return invoke<boolean>('export_file',{text})
}
