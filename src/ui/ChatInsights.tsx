import {useState,useSyncExternalStore} from 'react'
import type {Agent,ChatContextReference,ChatRound,ChatUsage,Thread} from '../domain/workflow.ts'
import {useI18n,type I18n} from '../i18n/index.ts'
import type {ChatRun} from './ChatRun'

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

function ConversationUsage({channel,run}:{channel:Thread,run?:ChatRun}){
  const {t}=useI18n()
  useRun(run)
  const usage=new Map<Agent,ChatRound[]>()
  for(const {trace} of channel.messages){
    if(!trace?.rounds?.length)continue
    const rounds=usage.get(trace.agent)??[]
    rounds.push(...trace.rounds)
    usage.set(trace.agent,rounds)
  }
  if(run&&!run.question.trace&&run.rounds.length)
    usage.set(run.agent,[...usage.get(run.agent)??[],...run.rounds])
  if(!usage.size)return null
  return <section aria-label={t('chat.sessionUsage')}>
    <small>{t('chat.sessionUsage')}</small>
    {[...usage].map(([agent,rounds])=><div key={agent} className="chat-agent-usage">
      <small>{agent}</small><Usage rounds={rounds}/>
    </div>)}
  </section>
}

export function ChatInsights({channel,run,references,onInspect}:{channel:Thread,run?:ChatRun,references:ChatContextReference[],onInspect:()=>void}){
  const {t}=useI18n()
  const [open,setOpen]=useState(false)
  if(!run&&!references.length&&!channel.messages.some(message=>message.trace?.rounds?.length))return null
  return <details className="chat-insights" onToggle={event=>setOpen(event.currentTarget.open)}>
    <summary onClick={onInspect}>{t('chat.details')}</summary>
    {references.length>0&&<section aria-label={t('chat.currentContext')}>
      <small>{t('chat.currentContext')}</small>
      <References items={references}/>
    </section>}
    {open&&<ConversationUsage channel={channel} run={run}/>}
  </details>
}
