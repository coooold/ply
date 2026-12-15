import {useSidebarMenu} from './SidebarMenu'
import {ArrowDown,Square,Trash2} from 'lucide-react'
import {useEffect,useLayoutEffect,useMemo,useRef,useState,useSyncExternalStore,type Ref} from 'react'
import {blocked,targets} from '../domain/taskRuns.ts'
import {visibleChatMessage,type ChatMessage,type Thread} from '../domain/workflow.ts'
import {Attachments} from './ChatAttachments'
import {ChatMarkdown} from './ChatMarkdown'
import {chatStepTitle,type ChatRun} from './ChatRun'
import {useI18n} from '../i18n/index.ts'
import {useApp} from './context'
import {testReceiptText} from '../domain/testReports.ts'
import './chat-log.css'

function useRun(run:ChatRun){
  useSyncExternalStore(run.subscribe,run.snapshot,run.snapshot)
}

export function StopButton({run}:{run:ChatRun}){
  const {notify}=useApp()
  const {t}=useI18n()
  useRun(run)
  const label=t(run.stopping?'chat.stopping':'chat.stopGeneration')
  return <button className="send stop-generation" type="button" aria-label={label} title={label}
    disabled={run.stopping||!!run.question.trace} onClick={()=>void run.stop().catch(error=>notify(String(error)))}>
    <Square fill="currentColor" aria-hidden="true"/>
  </button>
}

function Elapsed({started}:{started:number}){
  const {t}=useI18n()
  const seconds=()=>Math.floor((Date.now()-started)/1000)
  const [elapsed,setElapsed]=useState(seconds)
  useEffect(()=>{
    const timer=setInterval(()=>setElapsed(seconds()),1000)
    return ()=>clearInterval(timer)
  },[started])
  if(elapsed<1)return null
  return <span className="chat-elapsed" aria-hidden="true">· {elapsed<60?t('chat.durationSeconds',{count:elapsed}):
    t('chat.durationMinutes',{minutes:Math.floor(elapsed/60),seconds:elapsed%60})}</span>
}

function Response({run}:{run:ChatRun}){
  const {t}=useI18n()
  useRun(run)
  const actions=run.currentActions
  const active=actions.filter(step=>step.status==='running').at(-1)
  const recent=active?undefined:actions.reduce<(typeof actions)[number]|undefined>((last,step)=>
    step.finishedAt!==undefined&&step.finishedAt>=(last?.finishedAt??-1)?step:last,undefined)
  const status=run.stopping?t('chat.stopping'):
    active?t('chat.activity.activeAction',{action:chatStepTitle(active,t)}):
    run.text?t('chat.generating'):
    recent?t('chat.activity.lastAction',{action:chatStepTitle(recent,t),result:t(`chat.step.${recent.status}`)}):
    run.activity?t(`chat.activity.${run.activity}`,{agent:run.agent}):
    t('chat.waitingReply')
  return <div className="chat-reply">
    {run.text&&<ChatMarkdown text={run.text}/>}
    <div className="chat-status chat-status-live">
      <span role="status">{status}{!run.stopping&&actions.length>1&&(' · '+t('chat.actionCount',{count:actions.length}))}</span>
      <Elapsed started={run.started}/>
    </div>
  </div>
}

function Question({question,focus,hidden,queued,run,interrupted}:{
  question:Pick<ChatMessage,'text'|'attachments'|'trace'>
  focus?:Ref<HTMLDivElement>,hidden?:boolean,queued?:string,run?:ChatRun,interrupted?:boolean
}){
  const {t}=useI18n()
  const {text,attachments,trace}=question
  return <>
    {!hidden&&<div className="chat-question" tabIndex={-1} ref={focus}>
      <div className="chat-question-content">
        {text&&<p className="bubble">{text}</p>}
        <Attachments items={attachments}/>
      </div>
      {queued&&<div className="chat-status">{t('chat.queuedReason',{reason:queued})}</div>}
    </div>}
    {trace&&trace.outcome!=='done'?<div className="chat-reply">
      {trace.partial&&<ChatMarkdown text={trace.partial}/>}
      <div className="chat-status">{t(trace.outcome==='failed'?'chat.generationFailed':
        interrupted?'chat.generationInterrupted':'chat.generationStopped')}</div>
    </div>:!trace&&run&&<Response run={run}/>}
  </>
}

function scrollPosition(el:HTMLElement){
  return {top:el.scrollTop,height:el.scrollHeight,viewport:el.clientHeight}
}

export function ChatLog({channel,run}:{channel:Thread,run?:ChatRun}){
  const {w,historyJump,setHistoryJump,clearChat}=useApp()
  const {menu,copy}=useSidebarMenu()
  const {t}=useI18n()
  const log=useRef<HTMLDivElement>(null),body=useRef<HTMLDivElement>(null)
  const target=useRef<HTMLDivElement>(null)
  const jump=historyJump&&'channel' in historyJump&&historyJump.channel===channel?historyJump:undefined
  const following=useRef(true)
  const [browsing,setBrowsing]=useState(false)
  const lastScroll=useRef<ReturnType<typeof scrollPosition>>(null)
  const session=useMemo(()=>crypto.randomUUID(),[channel.messages])
  const historyMenu=menu(t('chat.history'),row=>{
    const selection=window.getSelection()
    const text=selection?.anchorNode&&row.contains(selection.anchorNode)?selection.toString():''
    return [
      !!text&&copy(t('chat.copy'),text),
      {label:t('chat.clear'),icon:Trash2,run:()=>{
        if(jump)setHistoryJump()
        void clearChat(channel)
      }}
    ]
  })

  function follow(value:boolean){
    following.current=value
    setBrowsing(!value)
  }
  function scrollToBottom(el:HTMLDivElement){
    el.scrollTop=el.scrollHeight
    lastScroll.current=scrollPosition(el)
  }
  useLayoutEffect(()=>{
    const el=log.current!
    follow(true)
    scrollToBottom(el)
    const observer=new ResizeObserver(()=>{
      if(following.current)scrollToBottom(el)
      else lastScroll.current=scrollPosition(el)
    })
    observer.observe(body.current!)
    observer.observe(el)
    return ()=>observer.disconnect()
  },[channel,session])
  useLayoutEffect(()=>{
    const el=log.current!,message=target.current
    if(!jump||!message)return
    follow(false)
    message.focus({preventScroll:true})
    const bounds=message.getBoundingClientRect()
    el.scrollTop+=bounds.top-el.getBoundingClientRect().top-Math.max(0,(el.clientHeight-bounds.height)/2)
    lastScroll.current=scrollPosition(el)
    setHistoryJump()
  },[jump,setHistoryJump])
  function scroll(){
    const previous=lastScroll.current
    const current=lastScroll.current=scrollPosition(log.current!)
    if(!previous||current.top===previous.top)return
    const atBottom=current.height-current.top-current.viewport<=2
    const resized=current.height!==previous.height||current.viewport!==previous.viewport
    // Anchoring or clamping during a resize must not resume following.
    if(following.current){
      if(current.top<previous.top&&!atBottom)follow(false)
    }else if(atBottom&&!resized)follow(true)
  }
  function latest(){
    const el=log.current!
    el.focus({preventScroll:true})
    follow(true)
    scrollToBottom(el)
  }

  const queue=(channel.queue??[]).filter(turn=>!turn.automatic&&!turn.quality&&!turn.publishOnly&&!turn.resume&&turn.retryOf===undefined)
  // The scheduler considers control turns first and preserves order within each group.
  queue.sort((a,b)=>Number(!!b.control)-Number(!!a.control))
  const queueTarget=queue.length?targets(w).find(item=>item.channel===channel):undefined
  const blocker=queueTarget&&blocked(queueTarget,t)
  const waitingSlot=t('chat.waitingSlot')
  const rows=channel.messages.map((message,index)=>{
    const {from,text}=message
    const focus=jump?.message===index?target:undefined
    const key=message.turnId?'turn:'+message.turnId:index
    if(from==='我')return <Question key={key} question={message} focus={focus} hidden={!visibleChatMessage(message)}
      run={run?.question===message?run:undefined} interrupted={channel.hold==='中断'&&channel.interrupted?.index===index}/>
    return <div key={key} className={from==='系统'?'chat-system':'chat-reply'} tabIndex={-1} ref={focus}>
      {from==='系统'?<p>{message.testReceipt?testReceiptText(message.testReceipt,t):text}</p>:<ChatMarkdown text={text}/>}
    </div>
  })
  for(const turn of queue){
    const reason=(!turn.control&&blocker)||(channel.active||run?t('chat.afterCurrentTurn'):waitingSlot)
    rows.push(<Question key={'turn:'+turn.id} question={turn} queued={reason}/>)
  }
  const latestLabel=t('chat.latestMessages')
  return <div className="transcript">
    <div className="chat-scroll" {...historyMenu} data-following={!browsing} ref={log} tabIndex={-1} onScroll={scroll}>
      <div key={session} className="messages" ref={body} role="log" aria-label={t('chat.history')}>{rows}</div>
    </div>
    {browsing&&<button type="button" className="chat-latest" aria-label={latestLabel} title={latestLabel} onClick={latest}>
      <ArrowDown aria-hidden="true"/>
    </button>}
  </div>
}
