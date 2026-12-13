import {BookOpen,ChevronDown} from 'lucide-react'
import {useSyncExternalStore} from 'react'
import {attachmentLabel} from '../domain/chatAttachments.ts'
import type {Agent,ChatContextReference,ChatRound,ChatUsage,Thread} from '../domain/workflow.ts'
import type {ChatRun} from './ChatRun'
import {useApp} from './context'

const idle=()=>()=>{}
const zero=()=>0
const formatInteger=new Intl.NumberFormat('zh-CN')
const formatCost=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',maximumSignificantDigits:5})
const dateTime=new Intl.DateTimeFormat('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false})

export function elapsed(ms:number){
  const s=Math.max(0,ms)/1000
  if(s<1)return Math.round(s*1000)+' 毫秒'
  if(s<60)return Math.floor(s)+' 秒'
  return Math.floor(s/60)+' 分 '+Math.floor(s%60)+' 秒'
}

const fields=[
  ['inputTokens','输入'],['outputTokens','输出'],['cacheReadTokens','缓存读取'],['cacheWriteTokens','缓存写入'],
  ['reasoningTokens','推理'],['costUsd','报告费用']
] as const satisfies readonly [keyof ChatUsage,string][]

export function Usage({rounds}:{rounds:readonly ChatRound[]}){
  const details=fields.flatMap(([field,name])=>{
    const values=rounds.flatMap(round=>{
      const value=round.usage?.[field]
      return value===undefined?[]:[value]
    })
    if(!values.length)return []
    const sum=values.reduce((a,b)=>a+b)
    const value=field==='costUsd'?formatCost.format(sum):formatInteger.format(sum)+' tokens'
    const coverage=values.length<rounds.length?' · '+values.length+'/'+rounds.length+' 轮':''
    return [<span key={field}>{name} {value}{coverage}</span>]
  })
  return details.length?<div className="chat-usage">{details}</div>:<small className="dim">暂无 CLI 用量记录</small>
}

export function References({items}:{items:readonly ChatContextReference[]}){
  return <ul className="chat-reference-list">{items.map(item=><li key={JSON.stringify(item)}>
    <small>{item.kind}</small> {item.label}{item.version!==undefined&&' · v'+item.version}
    {item.path&&<code title={item.path}>{item.path}</code>}
  </li>)}</ul>
}

const status={done:'已完成',failed:'失败',stopped:'已停止'}
export function ChatInsights({channel,run,references}:{channel:Thread,run?:ChatRun,references:ChatContextReference[]}){
  const {setHistoryJump}=useApp()
  useSyncExternalStore(run?.subscribe??idle,run?.snapshot??zero)
  const executions=channel.messages.flatMap((message,index)=>message.trace?[{message,index,trace:message.trace}]:[])
  const usage=new Map<Agent,ChatRound[]>()
  for(const {trace} of executions){
    const rounds=usage.get(trace.agent)??[]
    rounds.push(...trace.rounds??[])
    usage.set(trace.agent,rounds)
  }
  if(run&&!run.question.trace)usage.set(run.agent,[...usage.get(run.agent)??[],...run.rounds])
  const attachments=(run?run.question.attachments:channel.attachments)??[]
  const context=run?.question.context??references
  return <details className="chat-insights">
    <summary><BookOpen aria-hidden="true"/>会话详情<ChevronDown aria-hidden="true"/></summary>
    <div className="chat-insights-body">
      <section aria-label="当前上下文">
        <b>当前上下文</b>
        {attachments.length>0&&<ul className="chat-reference-list">{attachments.map(item=><li key={item.id}>
          <small>{item.kind==='image'?'图片':item.kind==='selection'?'选区':'文件'}</small> {attachmentLabel(item)}
        </li>)}</ul>}
        {context.length>0&&<References items={context}/>}
        {!attachments.length&&!context.length&&<p className="dim">暂无会话引用。</p>}
      </section>
      <section aria-label="会话资源用量">
        <b>会话资源用量</b>
        {usage.size?[...usage].map(([agent,rounds])=><div key={agent} className="chat-agent-usage">
          <small>{agent}</small><Usage rounds={rounds}/>
        </div>):<p className="dim">暂无 CLI 用量记录</p>}
      </section>
      <section aria-label="执行时间线">
        <b>执行时间线</b>
        {!executions.length&&!run&&<p className="dim">暂无执行记录</p>}
        {run&&!run.question.trace&&<button className="chat-execution" type="button"
          onClick={()=>setHistoryJump({channel,message:channel.messages.indexOf(run.question)})}>
          <span>{run.question.text||'附加上下文'}</span><small>{run.agent} · 运行中</small>
        </button>}
        {executions.reverse().map(({message,index,trace})=><button className="chat-execution" type="button" key={index}
          onClick={()=>setHistoryJump({channel,message:index})}>
          <span>{message.text||'附加上下文'}</span>
          <small>{[trace.startedAt&&dateTime.format(trace.startedAt),trace.agent,status[trace.outcome],elapsed(trace.duration)].filter(Boolean).join(' · ')}</small>
        </button>)}
      </section>
    </div>
  </details>
}
