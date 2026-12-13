import type {ChatActionKey,ChatMessage,ChatRound,ChatStep,ChatTrace} from '../domain/workflow.ts'
import type {ToolCall} from '../domain/requestFlow.ts'
import {basePack,languagePacks} from '../i18n/registry.ts'
import type {createI18n} from '../i18n/messages.ts'
import {cancelAsk,type AgentEvent} from '../platform/persistence'

const actionKeys=Object.keys(basePack.messages).filter(key=>key.startsWith('chat.action.')) as ChatActionKey[]
const actionKeySet=new Set<string>(actionKeys)
const historicalTitles=new Map(languagePacks.flatMap(({messages})=>
  actionKeys.map(key=>[messages[key],key] as const)))

function stepTitleKey(step:ChatStep){
  // Older local steps persisted only their rendered title. Provider events use different IDs.
  const key=step.titleKey??(step.id.startsWith('local-')?historicalTitles.get(step.title):undefined)
  return key&&actionKeySet.has(key)?key:undefined
}

export function chatStepTitle(step:ChatStep,t:ReturnType<typeof createI18n>['t']){
  const key=stepTitleKey(step)
  return key?t(key):step.title
}

export function chatStepDetail(step:ChatStep,t:ReturnType<typeof createI18n>['t']){
  if(stepTitleKey(step)==='chat.action.write_plan'){
    if(step.detail===basePack.messages['chat.plan.product'])return t('chat.plan.product')
    if(step.detail===basePack.messages['chat.plan.technical'])return t('chat.plan.technical')
  }
  return step.detail
}

// UI subscribers observe live output. The scheduler saves checkpoints independently of the active tab.
export class ChatRun {
  // Stopping the provider can still leave local file collection in progress.
  settle!:()=>void
  readonly settled=new Promise<void>(resolve=>{this.settle=resolve})
  readonly started=Date.now()
  private readonly clock=performance.now()
  readonly rounds:ChatRound[]=[]
  private listeners=new Set<()=>void>()
  private revision=0
  private requestId?:string
  private steps=new Map<string,ChatStep>()
  text=''
  stopping=false
  constructor(readonly question:ChatMessage,readonly agent:ChatTrace['agent'],
    readonly session?:(id:string)=>void,readonly model?:string){}
  subscribe=(listener:()=>void)=>{
    this.listeners.add(listener)
    return ()=>{this.listeners.delete(listener)}
  }
  snapshot=()=>this.revision
  get actions(){return [...this.steps.values()]}
  private elapsed(){return Math.round(performance.now()-this.clock)}
  private publish(){
    this.revision++
    this.listeners.forEach(listener=>listener())
  }
  check(){
    if(this.stopping)throw Error('已停止生成')
  }
  async stop(){
    if(this.stopping)return
    this.stopping=true
    this.publish()
    if(this.requestId){
      try{await cancelAsk(this.requestId)}
      catch(error){
        this.stopping=false
        this.publish()
        throw error
      }
    }
  }
  async ask(invoke:(live:{runId:string,onEvent:(event:AgentEvent)=>void})=>Promise<string>,structured:boolean){
    this.check()
    const runId=this.requestId=crypto.randomUUID()
    const index=this.rounds.length
    const round:ChatRound={startedAt:this.elapsed()}
    this.rounds.push(round)
    this.publish()
    try{
      const answer=await invoke({runId,onEvent:event=>{
        if(this.requestId!==runId)return
        if('type' in event&&event.type==='usage'){
          round.usage=event.usage
          this.publish()
          return
        }
        if(this.stopping)return
        if('type' in event){
          if(event.type==='session'){this.session?.(event.id);return}
          if(structured||/^\s*(?:```(?:json)?\s*)?\{\s*"(?:ply2|message|calls)"\s*:/.test(event.text))return
          this.text=event.text
        }else{
          const id=index+'-'+event.id
          const previous=this.steps.get(id)
          const now=this.elapsed()
          this.steps.set(id,{...previous,...event,id,
            startedAt:previous?.startedAt??now,finishedAt:event.status==='running'?undefined:previous?.finishedAt??now})
        }
        this.publish()
      }})
      this.check()
      round.outcome='done'
      return answer
    }catch(error){
      round.outcome=this.stopping?'stopped':'failed'
      throw error
    }finally{
      round.finishedAt=this.elapsed()
      this.requestId=undefined
      this.publish()
    }
  }
  async perform<T>(titleKey:ChatActionKey,fn:()=>Promise<T>){
    this.check()
    const step:ChatStep={id:'local-'+this.steps.size,title:basePack.messages[titleKey],titleKey,status:'running',startedAt:this.elapsed()}
    this.steps.set(step.id,step)
    this.publish()
    try{
      const result=await fn()
      step.status='done'
      return result
    }catch(error){
      step.status='failed'
      throw error
    }finally{step.finishedAt=this.elapsed();this.publish()}
  }
  record(call:ToolCall,status:'done'|'failed'){
    const {name,arguments:args}=call
    const detail=name==='read_task'?'T'+args.id:name==='write_plan'?
      basePack.messages[args.document==='product'?'chat.plan.product':'chat.plan.technical']:undefined
    const id='local-'+this.steps.size
    const now=this.elapsed()
    const key='chat.action.'+name
    const titleKey=actionKeySet.has(key)?key as ChatActionKey:undefined
    this.steps.set(id,{id,title:titleKey?basePack.messages[titleKey]:name,titleKey,detail,status,startedAt:now,finishedAt:now})
    this.publish()
  }
  finish(outcome:ChatTrace['outcome']){
    const steps=this.actions
    const duration=this.elapsed()
    for(const step of steps)if(step.status==='running'){
      step.status=outcome==='stopped'?'stopped':'unknown'
      step.finishedAt=duration
    }
    this.question.trace={agent:this.agent,model:this.model,steps,rounds:this.rounds,startedAt:this.started,duration,outcome,
      partial:outcome!=='done'&&this.text?this.text:undefined}
  }
}
