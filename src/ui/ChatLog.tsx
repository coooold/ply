import {ArrowDown,Check,ChevronRight,CircleAlert,Copy,Link2,LoaderCircle,MessageSquareQuote,Pencil,RotateCcw,Square} from 'lucide-react'
import {Fragment,useEffect,useLayoutEffect,useMemo,useRef,useState,useSyncExternalStore} from 'react'
import type {ChatContextReference,ChatStep,ChatTrace,SavedProject,SoloChat,Thread} from '../domain/workflow.ts'
import type {ChatAttachment} from '../domain/chatAttachments.ts'
import {Attachments} from './ChatAttachments'
import {ChatMarkdown} from './ChatMarkdown'
import {elapsed,References,Usage} from './ChatInsights'
import type {ChatRun} from './ChatRun'
import {useApp} from './context'
import {bindChatProject} from '../domain/directories.ts'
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
    <small>{labels[step.status]}{step.startedAt!==undefined&&<time>{'+'+elapsed(step.startedAt)}</time>}</small>
  </li>
}

function Timer({run}:{run:ChatRun}){
  const [now,tick]=useState(Date.now)
  useEffect(()=>{
    const timer=setInterval(()=>tick(Date.now()),1000)
    return ()=>clearInterval(timer)
  },[])
  return <small aria-live="off">{elapsed(now-run.started)}</small>
}
function Activity({trace,run,references,onExpand,local}:{local?:boolean,trace?:ChatTrace,run?:ChatRun,references?:ChatContextReference[],onExpand:()=>void}){
  const [open,toggle]=useState(false)
  useRun(run)
  const steps=run?.actions??trace!.steps
  const current=steps.filter(step=>step.status==='running').at(-1)
  const failed=steps.filter(step=>step.status==='failed').length
  const text=run?.text||trace?.partial
  const rounds=run?.rounds??trace?.rounds??[]
  const status=run?(run.stopping?'正在停止':current?.title||(text?'正在回复':'等待回复')):
    trace!.outcome==='failed'?'执行失败':trace!.outcome==='stopped'?'已停止':''
  const summary=[status,steps.length?steps.length+' 项操作':'',failed?failed+' 项失败':''].filter(Boolean).join(' · ')
  const expandable=steps.length>0||rounds.length>0||!!references?.length
  return <div className="chat-activity" data-outcome={trace?.outcome??'running'}>
    <div className="activity-line">
      <b title={local?'本地项目测试':run?.model??trace?.model}>{local?'本地测试':run?.agent??trace!.agent}</b>
      {run&&<LoaderCircle className="chat-spinner" aria-hidden="true"/>}
      {expandable?<button type="button" aria-expanded={open} title={current?.detail||summary||'执行详情'}
        onClick={()=>{if(!open)onExpand();toggle(!open)}}>
        <span>{summary||'执行详情'}</span><ChevronRight aria-hidden="true"/>
      </button>:<span>{summary}</span>}
      {run?<Timer run={run}/>:<small>{trace!.duration<1000?'不足 1 秒':elapsed(trace!.duration)}</small>}
    </div>
    {open&&<div className="chat-activity-detail">
      {steps.length>0&&<ol className="chat-steps" aria-label="操作记录">{steps.map(step=><Step key={step.id} step={step}/>)}</ol>}
      {rounds.length>0&&<section aria-label="本次执行用量">
        <small>{rounds.length} 轮 CLI 调用</small><Usage rounds={rounds}/>
      </section>}
      {!!references?.length&&<section aria-label="本次引用"><References items={references}/></section>}
    </div>}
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

function SuggestedProject({chat,project}:{chat:SoloChat,project:SavedProject}){
  const {w,edit,projects,locked}=useApp()
  const saved=w.projects?.find(p=>!p.folder&&p.root===project.root)
  const linked=chat.projects?.some(p=>p.root===project.root)
  const available=saved&&projects.some(p=>p.root===saved.root)
  const name=saved?.name??project.name
  return <div className="row suggested-project">
    <span title={project.root}><b>{name}</b><small>{project.root}</small></span>
    {linked?<small className="green">已关联</small>:available?
      <button className="btn" disabled={locked||!!chat.active} aria-label={'关联项目 '+name}
        onClick={()=>edit(()=>bindChatProject(chat,saved))}><Link2 aria-hidden="true"/>关联项目</button>
      :<small>项目不可用</small>}
  </div>
}

type LogProps={channel:Thread,run?:ChatRun,node:boolean,insert:(text:string,quote:boolean,attachments?:ChatAttachment[])=>void}
export function ChatLog({channel,run,node,insert}:LogProps){
  const {w,retry,historyJump,setHistoryJump}=useApp()
  const solo=w.chats[w.chat]
  const log=useRef<HTMLDivElement>(null),body=useRef<HTMLDivElement>(null)
  const target=useRef<HTMLElement>(null)
  const jump=historyJump&&'channel' in historyJump&&historyJump.channel===channel?historyJump:undefined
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
    setAway(!following.current)
  }
  const lastQuestion=messages.map(m=>m.from).lastIndexOf('我')
  const outcome=messages[lastQuestion]?.trace?.outcome
  const tryAgain=!messages[lastQuestion]?.planning&&(outcome==='failed'||outcome==='stopped')
  return <div className="transcript">
    <div className="chat-scroll" ref={log} onScroll={scroll}>
      <div key={session} className="messages" ref={body} role="log" aria-label="会话消息">
        {node&&!messages.length&&<p className="dim">点击节点右侧的执行按钮，或在下方发送消息。</p>}
        {messages.map((message,i)=>{
          const {from,text,trace}=message
          const live=run?.question===message?run:undefined
          if(from==='我')return <Fragment key={i}>
            <section className="chat-question" tabIndex={-1} ref={jump?.message===i?element=>{target.current=element}:undefined}>
              <div className="chat-question-content">
                {text&&<p className="bubble">{text}</p>}
                <Attachments items={message.attachments}/>
              </div>
              <div className="message-tools">
                {text&&<CopyMessage text={text}/>}
                <button type="button" title="重新编辑" aria-label="重新编辑" onClick={()=>insert(text,false,message.attachments)}><Pencil aria-hidden="true"/></button>
              </div>
            </section>
            {(live||trace)&&<Activity local={message.quality==='测试'||message.quality==='验收'} run={live} trace={trace} references={message.context} onExpand={()=>{following.current=false}}/>}
          </Fragment>
          const last=i===messages.length-1
          const previous=messages[i-1]
          const system=from==='系统'
          return <div key={i} className={system?'chat-system':'chat-reply'} tabIndex={-1} ref={jump?.message===i?element=>{target.current=element}:undefined}>
            {system?<><small>系统</small><p>{text}</p></>:<>
              {previous?.trace?.agent!==from&&(!run||run.question!==previous)&&<b>{from}</b>}
              <ChatMarkdown text={text}/>
              {solo===channel&&message.suggestedProjects?.map(project=>
                <SuggestedProject key={project.root} chat={solo} project={project}/>)}
            </>}
            <div className="message-tools">
              <CopyMessage text={text}/>
              {!system&&<button type="button" title="引用回复" aria-label="引用回复" onClick={()=>insert(text,true)}>
                <MessageSquareQuote aria-hidden="true"/>
              </button>}
              {!node&&!run&&last&&!system&&!previous?.quality&&outcome==='done'&&<button type="button" title="重新生成" aria-label="重新生成"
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
