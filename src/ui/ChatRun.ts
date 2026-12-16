import type {ChatActionKey,ChatMessage,ChatRound,ChatStep,ChatTrace} from '../domain/workflow.ts'
import {visibleFlowText,type ToolCall} from '../domain/requestFlow.ts'
import {basePack} from '../i18n/registry.ts'
import type {createI18n} from '../i18n/messages.ts'
import {cancelAsk,type AgentEvent,type AgentPhase} from '../platform/persistence'

const actionKeys=Object.keys(basePack.messages).filter(key=>key.startsWith('chat.action.')) as ChatActionKey[]
const actionKeySet=new Set<string>(actionKeys)
const providerStepKeys=new Map<string,Parameters<ReturnType<typeof createI18n>['t']>[0]>([
  ['执行命令','chat.step.command'],
  ['更改文件','chat.step.changeFiles'],
  ['调用工具','chat.step.tool'],
  ['管理子任务','chat.step.manageTasks'],
  ['搜索网页','chat.step.webSearch'],
  ['更新计划','chat.step.plan'],
  ['读取文件','chat.step.readFiles'],
  ['写入文件','chat.step.writeFiles'],
  ['编辑文件','chat.step.editFiles'],
  ['查找文件','chat.step.findFiles'],
  ['搜索内容','chat.step.searchContent'],
  ['打开网页','chat.step.openWeb'],
  ['委派子任务','chat.step.delegate']
])

export function chatStepTitle(step:ChatStep,t:ReturnType<typeof createI18n>['t']){
  const key=step.titleKey??providerStepKeys.get(step.title)
  return t(key??'chat.step.tool')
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
  private roundStart=0
  activity?:'starting'|AgentPhase
  text=''
  stopping=false
  constructor(readonly question:ChatMessage,readonly agent:ChatTrace['agent'],
    readonly session?:(id:string)=>void,readonly model?:string,private readonly reviewResult=false){}
  subscribe=(listener:()=>void)=>{
    this.listeners.add(listener)
    return ()=>{this.listeners.delete(listener)}
  }
  snapshot=()=>this.revision
  get actions(){return [...this.steps.values()]}
  get currentActions(){return this.actions.slice(this.roundStart)}
  private elapsed(){return Math.round(performance.now()-this.clock)}
  private publish(){
    this.revision++
    this.listeners.forEach(listener=>listener())
  }
  check(){
    if(this.stopping)throw Error('已停止生成')
  }
  async stop(keepStopped=false){
    if(this.stopping||this.question.trace)return
    this.stopping=true
    this.publish()
    if(this.requestId){
      try{await cancelAsk(this.requestId)}
      catch(error){
        if(!keepStopped)this.stopping=false
        this.publish()
        throw error
      }
    }
  }
  async ask(invoke:(live:{runId:string,onEvent:(event:AgentEvent)=>void})=>Promise<string>){
    this.check()
    const runId=this.requestId=crypto.randomUUID()
    const index=this.rounds.length
    const round:ChatRound={startedAt:this.elapsed()}
    this.roundStart=this.steps.size
    this.activity='starting'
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
          if(event.type==='phase'){
            if(this.activity!==event.phase){
              this.activity=event.phase
              this.publish()
            }
            return
          }
          if(event.type==='session'){this.session?.(event.id);return}
          if(this.reviewResult)return
          const text=visibleFlowText(event.text)
          if(text===undefined||text===this.text)return
          this.text=text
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
      if(!this.reviewResult)this.text=visibleFlowText(answer,true)??this.text
      round.outcome='done'
      return answer
    }catch(error){
      round.outcome=this.stopping?'stopped':'failed'
      throw error
    }finally{
      round.finishedAt=this.elapsed()
      this.closeSteps(round.finishedAt,this.stopping)
      this.activity=undefined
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
  clearText(){
    this.text=''
  }
  private closeSteps(duration:number,stopped:boolean){
    for(const step of this.currentActions)if(step.status==='running'){
      step.status=stopped?'stopped':'unknown'
      step.finishedAt=duration
    }
  }
  finish(outcome:ChatTrace['outcome']){
    const duration=this.elapsed()
    this.closeSteps(duration,outcome==='stopped')
    this.question.trace={agent:this.agent,model:this.model,steps:this.actions,rounds:this.rounds,startedAt:this.started,duration,outcome,
      partial:outcome!=='done'&&this.text?this.text:undefined}
    if(outcome==='done')this.clearText()
  }
}
