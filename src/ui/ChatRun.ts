import type {ChatMessage,ChatStep,ChatTrace} from '../domain/workflow.ts'
import type {ToolCall} from '../domain/requestFlow.ts'
import {cancelAsk,type AgentEvent} from '../platform/persistence'

const tools:Record<string,string>={
  get_workflow:'读取需求流程',read_task:'读取任务',write_plan:'写入方案',
  create_tasks:'创建任务',arrange_tasks:'调整任务顺序',advance_node:'推进流程'
}

// UI subscribers observe live output. The scheduler saves checkpoints independently of the active tab.
export class ChatRun {
  readonly started=Date.now()
  private listeners=new Set<()=>void>()
  private revision=0
  private requestId?:string
  private steps=new Map<string,ChatStep>()
  text=''
  stopping=false
  constructor(readonly question:ChatMessage,readonly agent:ChatTrace['agent'],
    readonly session?:(id:string)=>void){}
  subscribe=(listener:()=>void)=>{
    this.listeners.add(listener)
    return ()=>{this.listeners.delete(listener)}
  }
  snapshot=()=>this.revision
  get actions(){return [...this.steps.values()]}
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
    const round=this.steps.size
    try{
      const answer=await invoke({runId,onEvent:event=>{
        if(this.requestId!==runId||this.stopping)return
        if('type' in event){
          if(event.type==='session'){this.session?.(event.id);return}
          if(structured)return
          this.text=event.text
        }else{
          const id=round+'-'+event.id
          this.steps.set(id,{...this.steps.get(id),...event,id})
        }
        this.publish()
      }})
      this.check()
      return answer
    }finally{
      this.requestId=undefined
    }
  }
  async perform<T>(title:string,fn:()=>Promise<T>){
    this.check()
    const step:ChatStep={id:'local-'+this.steps.size,title,status:'running'}
    this.steps.set(step.id,step)
    this.publish()
    try{
      const result=await fn()
      step.status='done'
      return result
    }catch(error){
      step.status='failed'
      throw error
    }finally{this.publish()}
  }
  record(call:ToolCall,status:'done'|'failed'){
    const {name,arguments:args}=call
    const detail=name==='read_task'?'T'+args.id:name==='write_plan'?(args.document==='product'?'产品方案':'技术方案'):undefined
    const id='local-'+this.steps.size
    this.steps.set(id,{id,title:tools[name]??name,detail,status})
    this.publish()
  }
  finish(outcome:ChatTrace['outcome']){
    const steps=this.actions
    for(const step of steps)if(step.status==='running')step.status=outcome==='stopped'?'stopped':'unknown'
    this.question.trace={agent:this.agent,steps,duration:Date.now()-this.started,outcome,
      partial:outcome!=='done'&&this.text?this.text:undefined}
  }
}
