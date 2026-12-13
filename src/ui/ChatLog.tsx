import {Check,CircleAlert,LoaderCircle,Square} from 'lucide-react'
import {Fragment,useEffect,useLayoutEffect,useMemo,useRef,useState,type ReactNode} from 'react'
import type {ChatContextReference,ChatStep,ChatTrace,SavedProject,SoloChat,Thread} from '../domain/workflow.ts'
import {Attachments} from './ChatAttachments'
import {ChatMarkdown} from './ChatMarkdown'
import {ChatInsights,elapsed,References,Usage,useRun} from './ChatInsights'
import {chatStepDetail,chatStepTitle,type ChatRun} from './ChatRun'
import {useI18n} from '../i18n/index.ts'
import {useApp} from './context'
import {qualityTurnText} from '../domain/automation.ts'
import {testReceiptText} from '../domain/testReports.ts'
import './chat-log.css'

export function StopButton({run}:{run:ChatRun}){
  const {notify}=useApp()
  const {t}=useI18n()
  useRun(run)
  const label=t(run.stopping?'chat.stopping':'chat.stopGeneration')
  return <button className="send stop-generation" type="button" aria-label={label} title={label}
    disabled={run.stopping} onClick={()=>void run.stop().catch(error=>notify(String(error)))}>
    <Square fill="currentColor" aria-hidden="true"/>
  </button>
}

function Step({step}:{step:ChatStep}){
  const {t}=useI18n()
  const Icon={done:Check,running:LoaderCircle,stopped:Square,failed:CircleAlert,unknown:CircleAlert}[step.status]
  const detail=chatStepDetail(step,t)
  return <li data-status={step.status}>
    <Icon aria-hidden="true"/>
    <div>{chatStepTitle(step,t)}{detail&&<code>{detail}</code>}</div>
    <small>{t(`chat.step.${step.status}`)}{step.startedAt!==undefined&&<time>{'+'+elapsed(step.startedAt,t)}</time>}</small>
  </li>
}

function Timer({run}:{run:ChatRun}){
  const {t}=useI18n()
  const [now,tick]=useState(Date.now)
  useEffect(()=>{
    const timer=setInterval(()=>tick(Date.now()),1000)
    return ()=>clearInterval(timer)
  },[])
  return <small aria-live="off">{elapsed(now-run.started,t)}</small>
}
function Activity({trace,run,references,onInspect,local}:{local?:boolean,references?:ChatContextReference[],onInspect:()=>void}&
  ({trace:ChatTrace,run?:undefined}|{trace?:ChatTrace,run:ChatRun})){
  const {t}=useI18n()
  useRun(run)
  const steps=run?run.actions:trace.steps
  const current=steps.filter(step=>step.status==='running').at(-1)
  const failed=steps.filter(step=>step.status==='failed').length
  const text=run?.text||trace?.partial
  const rounds=run?.rounds??trace?.rounds??[]
  const status=run?(run.stopping?t('chat.stopping'):current?chatStepTitle(current,t):t(text?'chat.replying':'chat.waitingReply')):
    trace.outcome==='failed'?t('sidebar.state.runFailed'):trace.outcome==='stopped'?t('chat.step.stopped'):''
  const summary=[status,steps.length?t('chat.actionCount',{count:steps.length}):'',failed?t('chat.failureCount',{count:failed}):''].filter(Boolean).join(' · ')
  const expandable=steps.length>0||rounds.length>0||!!references?.length
  function line(summary:ReactNode){
    return <span className="activity-line">
      <b title={local?t('chat.localProjectTest'):run?run.model:trace.model}>{local?t('chat.localTest'):run?run.agent:trace.agent}</b>
      {run&&<LoaderCircle className="chat-spinner" aria-hidden="true"/>}
      <span className="activity-summary" title={current?chatStepDetail(current,t):undefined}>{summary}</span>
      {run?<Timer run={run}/>:<small>{elapsed(trace.duration,t)}</small>}
    </span>
  }
  return <div className="chat-activity" data-outcome={trace?.outcome??'running'}>
    {expandable?<details>
      <summary onClick={onInspect}>{line(summary||t('chat.executionDetails'))}</summary>
      <div className="chat-activity-detail">
        {steps.length>0&&<ol className="chat-steps" aria-label={t('chat.actionLog')}>{steps.map(step=><Step key={step.id} step={step}/>)}</ol>}
        {rounds.length>0&&<section aria-label={t('chat.executionUsage')}>
          <small>{t('chat.roundCount',{count:rounds.length})}</small><Usage rounds={rounds}/>
        </section>}
        {!!references?.length&&<section aria-label={t('chat.executionReferences')}><References items={references}/></section>}
      </div>
    </details>:line(summary)}
    {text&&<ChatMarkdown text={text}/>}
  </div>
}

function SuggestedProject({chat,project}:{chat:SoloChat,project:SavedProject}){
  const {t}=useI18n()
  const {w,projects}=useApp()
  const saved=w.projects?.find(p=>!p.folder&&p.root===project.root)
  const linked=chat.projects?.some(p=>p.root===project.root)
  const available=saved&&projects.some(p=>p.root===saved.root)
  const name=saved?.name??project.name
  return <div className="row suggested-project">
    <span title={project.root}><b>{name}</b><small>{project.root}</small></span>
    {linked?<small className="green">{t('chat.projectLinked')}</small>:!available&&<small>{t('chat.projectUnavailable')}</small>}
  </div>
}

type LogProps={channel:Thread,run?:ChatRun,node:boolean,references:ChatContextReference[]}
export function ChatLog({channel,run,node,references}:LogProps){
  const {w,historyJump,setHistoryJump}=useApp()
  const {t}=useI18n()
  const solo=w.chats[w.chat]
  const log=useRef<HTMLDivElement>(null),body=useRef<HTMLDivElement>(null)
  const target=useRef<HTMLElement>(null)
  const jump=historyJump&&'channel' in historyJump&&historyJump.channel===channel?historyJump:undefined
  const following=useRef(true)
  const lastTop=useRef(0)
  const {messages}=channel
  const session=useMemo(()=>crypto.randomUUID(),[channel])
  function latest(){
    const el=log.current!
    following.current=true
    el.scrollTop=el.scrollHeight
    lastTop.current=el.scrollTop
  }
  useLayoutEffect(()=>{
    latest()
    const observer=new ResizeObserver(()=>{if(following.current)latest();else scroll()})
    observer.observe(body.current!)
    observer.observe(log.current!)
    return ()=>observer.disconnect()
  },[channel])
  useLayoutEffect(()=>{if(run)latest()},[run])
  useLayoutEffect(()=>{
    if(!jump||!target.current)return
    following.current=false
    target.current.focus({preventScroll:true})
    target.current.scrollIntoView({block:'center'})
    setHistoryJump()
  },[jump,setHistoryJump])
  function scroll(){
    const el=log.current!
    // A queued scroll event may run after the next chunk has already made the log taller.
    if(following.current&&el.scrollTop===lastTop.current)return
    lastTop.current=el.scrollTop
    following.current=el.scrollHeight-el.scrollTop-el.clientHeight<32
  }
  const inspect=()=>{following.current=false}
  return <div className="transcript">
    <div className="chat-scroll" ref={log} onScroll={scroll}>
      <div key={session} className="messages" ref={body} role="log" aria-label={t('chat.history')}>
        <ChatInsights channel={channel} run={run} references={references} onInspect={inspect}/>
        {node&&!messages.length&&<p className="dim">{t('chat.nodeHint')}</p>}
        {messages.map((message,i)=>{
          const {from,text,trace}=message
          const live=run?.question===message?run:undefined
          const execution=live?{run:live}:trace?{trace}:undefined
          if(from==='我')return <Fragment key={i}>
            <section className="chat-question" tabIndex={-1} ref={jump?.message===i?element=>{target.current=element}:undefined}>
              <div className="chat-question-content">
                {text&&<p className="bubble">{message.quality?qualityTurnText(message.quality,t):text}</p>}
                <Attachments items={message.attachments}/>
              </div>
            </section>
            {execution&&<Activity local={message.quality==='测试'||message.quality==='验收'}
              {...execution} references={message.context} onInspect={inspect}/>}
          </Fragment>
          const previous=messages[i-1]
          const system=from==='系统'
          return <div key={i} className={system?'chat-system':'chat-reply'} tabIndex={-1} ref={jump?.message===i?element=>{target.current=element}:undefined}>
            {system?<><small>{t('chat.system')}</small><p>{message.testReceipt?testReceiptText(message.testReceipt,t):text}</p></>:<>
              {previous?.trace?.agent!==from&&(!run||run.question!==previous)&&<b>{from}</b>}
              <ChatMarkdown text={text}/>
              {solo===channel&&message.suggestedProjects?.map(project=>
                <SuggestedProject key={project.root} chat={solo} project={project}/>)}
            </>}
          </div>
        })}
      </div>
    </div>
  </div>
}
