import {ChevronRight} from 'lucide-react'
import {useEffect,useState} from 'react'
import type {ChatStep,ChatTrace} from '../domain/workflow.ts'
import {useI18n} from '../i18n/index.ts'
import {chatStepTitle,type ChatRun} from './ChatRun'
import './chat-activity.css'

type Text=ReturnType<typeof useI18n>['t']

function Duration({milliseconds}:{milliseconds:number}){
  const {t}=useI18n()
  const seconds=Math.max(0,Math.floor(milliseconds/1000))
  if(!seconds)return null
  return <time className="chat-activity-duration" dateTime={'PT'+seconds+'S'}>{seconds<60?
    t('chat.durationSeconds',{count:seconds}):
    t('chat.durationMinutes',{minutes:Math.floor(seconds/60),seconds:seconds%60})}</time>
}

function Elapsed({started}:{started:number}){
  const [now,setNow]=useState(Date.now)
  useEffect(()=>{
    setNow(Date.now())
    const timer=setInterval(()=>setNow(Date.now()),1000)
    return ()=>clearInterval(timer)
  },[started])
  return <Duration milliseconds={now-started}/>
}

function ActionLog({actions,t}:{actions:ChatStep[],t:Text}){
  if(!actions.length)return null
  return <details className="chat-action-log">
    <summary className="chat-status" aria-label={t('chat.actionLog')+' · '+t('chat.actionCount',{count:actions.length})}>
      <ChevronRight aria-hidden="true"/>{t('chat.actionCount',{count:actions.length})}
    </summary>
    <ol>
      {actions.map(step=><li key={step.id}>
        <span>{chatStepTitle(step,t)}</span>
        <span className="chat-action-result">{t(`chat.step.${step.status}`)}</span>
      </li>)}
    </ol>
  </details>
}

export function ChatActivity({run,trace,interrupted}:{run?:ChatRun,trace?:ChatTrace,interrupted?:boolean}){
  const {t}=useI18n()
  const live=trace?undefined:run
  const current=live?.currentActions??[]
  const active=current.filter(step=>step.status==='running').at(-1)
  const recent=active?undefined:current.reduce<ChatStep|undefined>((last,step)=>
    step.finishedAt!==undefined&&step.finishedAt>=(last?.finishedAt??-1)?step:last,undefined)
  const actions=trace?.steps??live?.actions??[]
  const status=trace?trace.outcome==='done'?undefined:t(trace.outcome==='failed'?'chat.generationFailed':
    interrupted?'chat.generationInterrupted':'chat.generationStopped'):
    live?.stopping?t('chat.stopping'):
    active?t('chat.activity.activeAction',{action:chatStepTitle(active,t)}):
    live?.text?t('chat.generating'):
    recent?t('chat.activity.lastAction',{action:chatStepTitle(recent,t),result:t(`chat.step.${recent.status}`)}):
    live?.activity?t(`chat.activity.${live.activity}`,{agent:live.agent}):
    live?t('chat.waitingReply'):undefined
  if(!status&&!actions.length)return null
  return <div className="chat-activity">
    {(status||trace&&trace.duration>=1000)&&<div className={'chat-status chat-activity-label'+(live?' chat-status-live':'')}>
      {status&&<span role={live?'status':undefined}>{status}</span>}
      {live?<Elapsed started={live.started}/>:trace&&<Duration milliseconds={trace.duration}/>}
    </div>}
    <ActionLog actions={actions} t={t}/>
  </div>
}
