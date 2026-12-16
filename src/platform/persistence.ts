import type {ChatUsage, Settings, Workspace, Source, Thread} from '../domain/workflow.ts'
import type {Agent,AgentOptions} from '../domain/agents.ts'
import type {ImageAttachment} from '../domain/chatAttachments.ts'
import type {PstackStage} from '../domain/pstack.ts'
import type {Server,Extensions,SkillCatalog,ExtensionSnapshot,SkillRepositorySyncResult} from '../domain/extensions.ts'
import {importLegacyPlans} from '../data/legacyPlans.ts'
import {migrateRequestEditors} from '../domain/sessionEditor.ts'
import {seed,upgrade} from '../data/seed.ts'

type Invoke=<T>(command:string,args?:Record<string,unknown>)=>Promise<T>
type DesktopChannel<T>={onmessage:(event:T)=>void}
declare global { interface Window {__TAURI__?:{core:{invoke:Invoke,Channel?:new <T>()=>DesktopChannel<T>}}} }
export const invoke:Invoke=(command,args)=>{
  const bridge=window.__TAURI__?.core
  if(!bridge)return Promise.reject(Error('请从桌面应用启动 Ply'))
  return bridge.invoke(command,args)
}
export const storageInfo=()=>invoke<[string,string,string|null]>('storage_info')
export type SessionDirectories={cwd?:string,related?:string[],review?:[string,string]}
type AskOptions=Partial<Pick<AgentOptions,'effort'|'fast'>> & {sessionId?:string,pstack?:PstackStage,images?:readonly ImageAttachment[]}
export type AgentPhase='started'|'processing'
export type AgentEvent=
  | {type:'phase',phase:AgentPhase}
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
export const testMcpServer=(server:Server)=>invoke<string>('test_mcp_server',{server})
export const loadExtensions=()=>invoke<ExtensionSnapshot>('load_extensions')
export const loadSkillCatalog=()=>invoke<SkillCatalog>('skill_catalog')
export const saveExtensions=(expected:number,config:Extensions)=>invoke<number>('save_extensions',{expected,config})
export const syncSkillRepository=(expected:number,address:string)=>
  invoke<SkillRepositorySyncResult>('sync_skill_repository',{expected,address})
const name='local'
type SavedSnapshot={revision:number,data:string}
let savedSnapshot:SavedSnapshot|null=null
let queue=Promise.resolve()
let failed=false
const committedPreferences=new WeakMap<Workspace,Pick<Workspace,'settings'|'limit'|'knowledge'>>()
const pendingOptions=new Set<{workspace:Workspace,channel:Thread}>()
export async function flush(){
  await queue
  if(failed)throw Error('保存失败，请先导出当前内容')
}

export async function load():Promise<Workspace>{
  await flush()
  savedSnapshot=await invoke<SavedSnapshot|null>('load',{name})
  const raw=savedSnapshot?.data
  const w=raw?JSON.parse(raw):seed()
  if(w.schema!==1||w.mode!==name||!Array.isArray(w.requests))throw Error('工作区数据无法读取，已停止写入')
  const workspace=upgrade(w)
  const plansChanged=await importLegacyPlans(workspace,(root,path)=>invoke<Source|null>('read_plan_file',{root,path}))
  if(migrateRequestEditors(workspace)||plansChanged){
    await writeSnapshot(JSON.stringify(workspace))
  }
  return workspace
}
async function writeSnapshot(data:string){
  const revision=await invoke<number>('save',{name,expected:savedSnapshot?.revision??0,data})
  savedSnapshot={revision,data}
  return savedSnapshot
}
function captureSnapshot(w:Workspace){
  const pending=Array.from(pendingOptions).filter(entry=>entry.workspace===w).map(entry=>entry.channel)
  // A single clone preserves the identity of each thread inside the snapshot.
  const [snapshot,threads]=structuredClone([w,pending] as const)
  const previous=committedPreferences.get(w)
  return ()=>{
    // Earlier option writes have now either committed or been cancelled.
    // Keep the original drafts and messages captured at enqueue time.
    pending.forEach((channel,index)=>{threads[index].composer=channel.composer})
    // Only a successful settings write ahead of this snapshot can change its preferences.
    const committed=committedPreferences.get(w)
    return committed&&committed!==previous?{...snapshot,...committed}:snapshot
  }
}
export function persist(w:Workspace,report:(error:string)=>void){
  if(failed)return
  const snapshot=captureSnapshot(w)
  queue=queue.then(async()=>{
    if(!failed)await writeSnapshot(JSON.stringify(snapshot()))
  }).catch(e=>{failed=true;report(String(e))})
}

export function saveWorkspaceSettings(w:Workspace,prefs:Partial<Settings>,limit:number,knowledge?:Workspace["knowledge"]){
  const snapshot=captureSnapshot(w)
  const saved=queue.then(async()=>{
    if(failed)throw Error('保存失败，请先导出当前内容')
    const workspace=snapshot()
    const committed={settings:{...workspace.settings,...prefs},limit,...(knowledge?{knowledge}:{})}
    await writeSnapshot(JSON.stringify({...workspace,...committed}))
    committedPreferences.set(w,committed)
    Object.assign(w,committed)
  })
  // A rejected settings draft was never applied, so the next submission can retry.
  queue=saved.catch(()=>{})
  return saved
}

export class ConversationOptionsSaveError extends Error {}
export function saveConversationOptions(w:Workspace,channel:Thread,prepare:()=>AgentOptions){
  const entry={workspace:w,channel}
  pendingOptions.add(entry)
  const saved=queue.then(async()=>{
    let options=prepare()
    // Only a snapshot acknowledged by storage is a valid rollback target.
    async function writeOptionsSnapshot(data:string){
      try{return await writeSnapshot(data)}
      catch(error){throw new ConversationOptionsSaveError(error instanceof Error?error.message:String(error))}
    }
    if(failed)throw new ConversationOptionsSaveError('保存失败，请先导出当前内容')
    let rollback=savedSnapshot
    if(!rollback){
      rollback=await writeOptionsSnapshot(JSON.stringify(w))
      options=prepare()
    }
    // Serialize the proposed change without making it visible to other turns.
    await writeOptionsSnapshot(JSON.stringify(w,(_key,value)=>value===channel?{...channel,composer:options}:value))
    try{prepare()}
    catch(error){
      // Restore the pre-proposal snapshot before releasing queued workspace edits.
      await writeSnapshot(rollback.data)
      throw error
    }
    channel.composer=options
  })
  // Like settings, a rejected proposal never entered live state. Later saves can proceed.
  queue=saved.then(()=>{pendingOptions.delete(entry)},()=>{pendingOptions.delete(entry)})
  return saved
}
export async function importSource():Promise<Source|null>{
  return invoke<Source|null>('import_file')
}
export function exportSource(text:string){
  return invoke<boolean>('export_file',{text})
}
