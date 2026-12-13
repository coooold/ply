import {useSyncExternalStore} from 'react'
import type {Agent,ChatContextReference,ChatRound,ChatUsage,Thread} from '../domain/workflow.ts'
import {useI18n,type I18n} from '../i18n/index.ts'
import type {ChatRun} from './ChatRun'
import {useApp} from './context'
import {attachmentDisplayName,attachmentLabel} from '../domain/chatAttachments.ts'

const idle=()=>()=>{}
const zero=()=>0
export function useRun(run?:ChatRun){
  const snapshot=run?.snapshot??zero
  useSyncExternalStore(run?.subscribe??idle,snapshot,snapshot)
}

export function elapsed(ms:number,t:I18n['t']){
  const s=Math.max(0,ms)/1000
  if(s<1)return t('chat.durationMilliseconds',{count:Math.round(s*1000)})
  if(s<60)return t('chat.durationSeconds',{count:Math.floor(s)})
  return t('chat.durationMinutes',{minutes:Math.floor(s/60),seconds:Math.floor(s%60)})
}

const fields=[
  'inputTokens','outputTokens','cacheReadTokens','cacheWriteTokens','reasoningTokens','costUsd'
] as const satisfies readonly (keyof ChatUsage)[]

export function Usage({rounds}:{rounds:readonly ChatRound[]}){
  const {t,formatNumber}=useI18n()
  const details=fields.flatMap(field=>{
    const values=rounds.flatMap(round=>{
      const value=round.usage?.[field]
      return value===undefined?[]:[value]
    })
    if(!values.length)return []
    const sum=values.reduce((a,b)=>a+b,0)
    const value=field==='costUsd'?formatNumber(sum,{style:'currency',currency:'USD',maximumSignificantDigits:5}):
      t('chat.tokens',{count:sum})
    const coverage=values.length<rounds.length?' · '+t('chat.roundCoverage',{recorded:values.length,total:rounds.length}):''
    return [<span key={field}>{t(`chat.usage.${field}`)} {value}{coverage}</span>]
  })
  return details.length?<div className="chat-usage">{details}</div>:<small className="dim">{t('chat.noUsage')}</small>
}

const referenceKinds={
  方案:'plan',上游成果:'upstream',项目知识:'project',接口约定:'contract'
} as const
export function References({items}:{items:readonly ChatContextReference[]}){
  const {t}=useI18n()
  return <ul className="chat-reference-list">{items.map(item=><li key={JSON.stringify(item)}>
    <small>{t(`chat.reference.${referenceKinds[item.kind]}`)}</small> {item.label}{item.version!==undefined&&' · v'+item.version}
    {item.path&&<code title={item.path}>{item.path}</code>}
  </li>)}</ul>
}

export function ChatInsights({channel,run,references}:{channel:Thread,run?:ChatRun,references:ChatContextReference[]}){
  const {t,formatDate}=useI18n()
  const {setHistoryJump}=useApp()
  useRun(run)
  const executions=channel.messages.flatMap((message,index)=>message.trace?[{message,index,trace:message.trace}]:[])
  const usage=new Map<Agent,ChatRound[]>()
  for(const {trace} of executions){
    const rounds=usage.get(trace.agent)??[]
    rounds.push(...trace.rounds??[])
    usage.set(trace.agent,rounds)
  }
  const live=run&&!run.question.trace?run:undefined
  if(live)usage.set(live.agent,[...usage.get(live.agent)??[],...live.rounds])
  const liveIndex=live?channel.messages.indexOf(live.question):-1
  const attachments=(run?run.question.attachments:channel.attachments)??[]
  const context=run?.question.context??references
  return <div className="chat-insights-body">
    <section aria-label={t('chat.currentContext')}>
      <b>{t('chat.currentContext')}</b>
      {attachments.length>0&&<ul className="chat-reference-list">{attachments.map(item=><li key={item.id}>
        <small>{t(`chat.attachmentKind.${item.kind}`)}</small>{' '}
        {item.kind==='image'?attachmentDisplayName(item,()=>t('chat.clipboardImage')):
          attachmentLabel(item,(location,lines)=>t('chat.attachmentLines',{location,lines}))}
      </li>)}</ul>}
      {context.length>0&&<References items={context}/>}
      {!attachments.length&&!context.length&&<p className="dim">{t('chat.noContext')}</p>}
    </section>
    <section aria-label={t('chat.sessionUsage')}>
      <b>{t('chat.sessionUsage')}</b>
      {usage.size?[...usage].map(([agent,rounds])=><div key={agent} className="chat-agent-usage">
        <small>{agent}</small><Usage rounds={rounds}/>
      </div>):<p className="dim">{t('chat.noUsage')}</p>}
    </section>
    <section aria-label={t('chat.timeline')}>
      <b>{t('chat.timeline')}</b>
      {!executions.length&&liveIndex<0&&<p className="dim">{t('chat.noExecutions')}</p>}
      {live&&liveIndex>=0&&<button className="chat-execution" type="button"
        onClick={()=>setHistoryJump({channel,message:liveIndex})}>
        <span>{live.question.text||t('chat.contextOnly')}</span><small>{live.agent} · {t('sidebar.state.running')}</small>
      </button>}
      {executions.reverse().map(({message,index,trace})=><button className="chat-execution" type="button" key={index}
        onClick={()=>setHistoryJump({channel,message:index})}>
        <span>{message.text||t('chat.contextOnly')}</span>
        <small>{[trace.startedAt&&formatDate(trace.startedAt,{dateStyle:'short',timeStyle:'short'}),trace.agent,
          t(`chat.step.${trace.outcome}`),elapsed(trace.duration,t)].filter(Boolean).join(' · ')}</small>
      </button>)}
    </section>
  </div>
}
