import {ArrowDown,Check,ChevronRight,CircleAlert,Copy,LoaderCircle,MessageSquareQuote,Pencil,RotateCcw,Square} from 'lucide-react'
import {Fragment,useEffect,useLayoutEffect,useMemo,useRef,useState,useSyncExternalStore} from 'react'
import type {ChatStep,ChatTrace,Thread} from '../domain/workflow.ts'
import type {ChatAttachment} from '../domain/chatAttachments.ts'
import {Attachments} from './ChatAttachments'
import {ChatMarkdown} from './ChatMarkdown'
import type {ChatRun} from './ChatRun'
import {useApp} from './context'
import './chat-log.css'

const idle=()=>()=>{}
const zero=()=>0
function useRun(run?:ChatRun){
  return useSyncExternalStore(run?.subscribe??idle,run?.snapshot??zero)
}

export function StopButton({run}:{run:ChatRun}){
  const {notify}=useApp()
  useRun(run)
  const label=run.stopping?'正在停止':'停止生成'
  return <button className="send stop-generation" type="button" aria-label={label} title={label}
    disabled={run.stopping} onClick={()=>void run.stop().catch(error=>notify(String(error)))}>
    <Square fill="currentColor" aria-hidden="true"/>
  </button>
}

const labels={done:'已完成',failed:'失败',running:'进行中',stopped:'已停止',unknown:'未返回结果'}
function Step({step}:{step:ChatStep}){
  const Icon={done:Check,running:LoaderCircle,stopped:Square,failed:CircleAlert,unknown:CircleAlert}[step.status]
  return <li data-status={step.status}>
    <Icon aria-hidden="true"/>
    <div>{step.title}{step.detail&&<code>{step.detail}</code>}</div>
    <small>{labels[step.status]}</small>
  </li>
}

function elapsed(ms:number){
  const s=Math.max(0,Math.floor(ms/1000))
  return s>=60?Math.floor(s/60)+' 分 '+s%60+' 秒':s+' 秒'
}
function Timer({run}:{run:ChatRun}){
  const [now,tick]=useState(Date.now)
  useEffect(()=>{
    const timer=setInterval(()=>tick(Date.now()),1000)
    return ()=>clearInterval(timer)
  },[])
  return <small aria-live="off">{elapsed(now-run.started)}</small>
}
function Activity({trace,run,onExpand}:{trace?:ChatTrace,run?:ChatRun,onExpand:()=>void}){
  const [open,toggle]=useState(false)
  useRun(run)
  const steps=run?.actions??trace!.steps
  const current=steps.filter(step=>step.status==='running').at(-1)
  const failed=steps.filter(step=>step.status==='failed').length
  const text=run?.text||trace?.partial
  const status=run?(run.stopping?'正在停止':current?.title||(text?'正在回复':'等待回复')):
    trace!.outcome==='failed'?'执行失败':trace!.outcome==='stopped'?'已停止':''
  const summary=[status,steps.length?steps.length+' 项操作':'',failed?failed+' 项失败':''].filter(Boolean).join(' · ')
  return <div className="chat-activity" data-outcome={trace?.outcome??'running'}>
    <div className="activity-line">
      <b>{run?.agent??trace!.agent}</b>
      {run&&<LoaderCircle className="chat-spinner" aria-hidden="true"/>}
      {steps.length>0?<button type="button" aria-expanded={open} title={current?.detail||summary}
        onClick={()=>{if(!open)onExpand();toggle(!open)}}>
        <span>{summary}</span><ChevronRight aria-hidden="true"/>
      </button>:<span>{summary}</span>}
      {run?<Timer run={run}/>:<small>{trace!.duration<1000?'不足 1 秒':elapsed(trace!.duration)}</small>}
    </div>
    {open&&<ol className="chat-steps" aria-label="操作记录">{steps.map(step=><Step key={step.id} step={step}/>)}</ol>}
    {text&&<ChatMarkdown text={text}/>}
  </div>
}

function CopyMessage({text}:{text:string}){
  const [copied,setCopied]=useState(false)
  const {notify}=useApp()
  const Icon=copied?Check:Copy
  useEffect(()=>{
    if(!copied)return
    const timer=setTimeout(()=>setCopied(false),1600)
    return ()=>clearTimeout(timer)
  },[copied])
  async function copy(){
    try{await navigator.clipboard.writeText(text);setCopied(true)}
    catch{notify('无法复制消息')}
  }
  const label=copied?'已复制':'复制消息'
  return <button type="button" title={label} aria-label={label} onClick={copy}><Icon aria-hidden="true"/></button>
}

type LogProps={channel:Thread,run?:ChatRun,node:boolean,insert:(text:string,quote:boolean,attachments?:ChatAttachment[])=>void}
export function ChatLog({channel,run,node,insert}:LogProps){
  const {retry}=useApp()
  const log=useRef<HTMLDivElement>(null),body=useRef<HTMLDivElement>(null)
  const following=useRef(true)
  const lastTop=useRef(0)
  const [away,setAway]=useState(false)
  const {messages}=channel
  const session=useMemo(()=>crypto.randomUUID(),[channel])
  function latest(){
    const el=log.current!
    following.current=true
    el.scrollTop=el.scrollHeight
    lastTop.current=el.scrollTop
    setAway(false)
  }
  useLayoutEffect(()=>{
    latest()
    const observer=new ResizeObserver(()=>{if(following.current)latest();else scroll()})
    observer.observe(body.current!)
    observer.observe(log.current!)
    return ()=>observer.disconnect()
  },[channel])
  useLayoutEffect(()=>{if(run)latest()},[run])
  function scroll(){
    const el=log.current!
    // A queued scroll event may run after the next chunk has already made the log taller.
    if(following.current&&el.scrollTop===lastTop.current)return
    lastTop.current=el.scrollTop
    following.current=el.scrollHeight-el.scrollTop-el.clientHeight<32
    setAway(!following.current)
  }
  const lastQuestion=messages.map(m=>m.from).lastIndexOf('我')
  const outcome=messages[lastQuestion]?.trace?.outcome
  const tryAgain=outcome==='failed'||outcome==='stopped'
  return <div className="transcript">
    <div className="chat-scroll" ref={log} onScroll={scroll}>
      <div key={session} className="messages" ref={body} role="log" aria-label="会话消息">
        {node&&!messages.length&&<p className="dim">点击节点右侧的执行按钮，或在下方发送消息。</p>}
        {messages.map((message,i)=>{
          const {from,text,trace}=message
          const live=run?.question===message?run:undefined
          if(from==='我')return <Fragment key={i}>
            <section className="chat-question">
              <div className="chat-question-content">
                {text&&<p className="bubble">{text}</p>}
                <Attachments items={message.attachments}/>
              </div>
              <div className="message-tools">
                {text&&<CopyMessage text={text}/>}
                <button type="button" title="重新编辑" aria-label="重新编辑" onClick={()=>insert(text,false,message.attachments)}><Pencil aria-hidden="true"/></button>
              </div>
            </section>
            {(live||trace)&&<Activity run={live} trace={trace} onExpand={()=>{following.current=false}}/>}
          </Fragment>
          const last=i===messages.length-1
          const previous=messages[i-1]
          const system=from==='系统'
          return <div key={i} className={system?'chat-system':'chat-reply'}>
            {system?<><small>系统</small><p>{text}</p></>:<>
              {previous?.trace?.agent!==from&&(!run||run.question!==previous)&&<b>{from}</b>}
              <ChatMarkdown text={text}/>
            </>}
            <div className="message-tools">
              <CopyMessage text={text}/>
              {!system&&<button type="button" title="引用回复" aria-label="引用回复" onClick={()=>insert(text,true)}>
                <MessageSquareQuote aria-hidden="true"/>
              </button>}
              {!node&&!run&&last&&!system&&outcome==='done'&&<button type="button" title="重新生成" aria-label="重新生成"
                onClick={()=>void retry(channel,lastQuestion)}><RotateCcw aria-hidden="true"/></button>}
            </div>
          </div>
        })}
        {!run&&tryAgain&&<button className="retry-message" onClick={()=>void retry(channel,lastQuestion)}><RotateCcw aria-hidden="true"/>重试</button>}
      </div>
    </div>
    {away&&<button type="button" className="jump-latest" title="回到最新消息" aria-label="回到最新消息" onClick={latest}>
      <ArrowDown aria-hidden="true"/>
    </button>}
  </div>
}
