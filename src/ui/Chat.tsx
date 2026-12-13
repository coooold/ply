import {ChatInsights} from './ChatInsights'
import {useComposerPopover} from './useComposerPopover'
import {conversationOptions} from '../domain/agents.ts'
import {nodeTitle} from '../domain/flowDefinition.ts'
import {ChatDirectory} from './ChatDirectory'
import {ChatLog,StopButton} from './ChatLog'
import {useEffect,useId,useLayoutEffect,useRef,useState} from 'react'
import {ArrowUp,Info,MessageSquare} from 'lucide-react'
import {label,type Thread} from '../domain/workflow.ts'
import {executionContext,soloContext} from '../domain/chatContext.ts'
import {runScope} from '../domain/taskRuns.ts'
import {useI18n} from '../i18n/index.ts'
import {useApp} from './context'
import {Attachments,readAttachment} from './ChatAttachments'
import {chatChannel,editAttachments} from './useChatAttachments'
import {RunControls} from './RunControls'
import './chat.css'

export function Chat(){
  const app=useApp()
  const {t:translate}=useI18n()
  const {w,r,t,edit,running,send,available,notify}=app
  const solo=w.chats[w.chat]
  const flow=!solo&&r.activeNode?r.flow:undefined
  const node=flow?.definition.nodes.find(n=>n.id===r.activeNode)
  const current=flow?.definition.nodes.find(n=>n.id===flow.current)
  const channel=chatChannel(app)!
  const details=useComposerPopover(channel)
  const detailsId=useId()
  const box=useRef<HTMLTextAreaElement>(null)
  const upload=useRef<HTMLInputElement>(null)
  const pickerChannel=useRef<Thread>(undefined)
  const [reads,setReads]=useState(()=>new Map<Thread,number>())
  const reading=reads.has(channel)
  const attachmentHint=useId()
  const planningNode=node&&node.id===flow?.definition.nodes[0]?.id
  const active=running.find(job=>job.channel===channel||planningNode&&job.channel===r.talk)
  const task=!solo&&!node?t:undefined
  const primary=task&&runScope({request:r,task,channel,title:label(task)}).find(project=>
    project.root&&!w.projects?.some(registered=>registered.root===project.root&&registered.folder))?.root
  const references=solo?soloContext(w,solo):node?executionContext(w,r,node.id):task?
    executionContext(w,r,task,task.scopedProject&&r.primaryRoot!==primary):[]
  const {agent}=conversationOptions(channel)
  const queueMessage=translate('chat.queueMessage')
  const title=solo?(solo.untitled?translate('sidebar.untitled'):solo.title):
    node?nodeTitle(flow!.definition,node,translate):label(t)
  const currentLabel=flow&&node&&current&&current!==node?
    translate('chat.currentNode',{name:nodeTitle(flow.definition,current,translate)}):undefined
  useLayoutEffect(()=>{
    if(solo&&!solo.messages.length&&!solo.draft&&!solo.attachments?.length)
      box.current?.focus({preventScroll:true})
  },[solo])
  useEffect(()=>{const el=box.current;if(el){el.style.height='auto';el.style.height=el.scrollHeight+'px'}},[channel.draft,channel])

  const liveText=useRef(translate)
  useLayoutEffect(()=>{liveText.current=translate},[translate])
  async function attach(origin:Thread,files:File[]){
    if(!files.length)return
    const translate:typeof liveText.current=(key,params)=>liveText.current(key,params)
    function updateReading(delta:number){
      setReads(previous=>{
        const next=new Map(previous)
        const remaining=(next.get(origin)??0)+delta
        if(remaining>0)next.set(origin,remaining)
        else next.delete(origin)
        return next
      })
    }
    updateReading(1)
    try{
      for(const file of files){
        try{editAttachments(app,origin,[await readAttachment(file,translate)],translate)}
        catch(error){
          notify(translate('chat.cannotAttach',{
            name:file.name||translate('chat.clipboardImage'),
            error:error instanceof Error?error.message:String(error)
          }))
        }
      }
    }finally{updateReading(-1)}
  }
  function submit(){
    if(reading||(!channel.draft.trim()&&!channel.attachments?.length))return
    void send(channel)
    box.current?.focus()
  }
  return <section id="workspace-chat" className="chat session-chat" aria-label={title}>
    <header>
      <div className="row chatHead"><MessageSquare aria-hidden="true"/><b title={title}>{title}</b>
        {node&&<small className="node-context" title={r.title}>{r.title}</small>}
        {currentLabel&&<small className="blue node-current" title={currentLabel}>{currentLabel}</small>}
        {node&&!current&&<small className="green">{translate('chat.flowDone')}</small>}
        <div className="chat-insights-anchor" {...details.containerProps}>
          <button type="button" className="chat-insights-toggle" {...details.triggerProps}
            aria-label={translate('chat.details')} aria-controls={detailsId} title={translate('chat.details')}
            onClick={event=>{
              event.currentTarget.focus({preventScroll:true})
              details.triggerProps.onClick()
            }}>
            <Info aria-hidden="true"/>
          </button>
          <section className="chat-insights" id={detailsId} aria-label={translate('chat.details')} hidden={!details.open}>
            {details.open&&<ChatInsights channel={channel} run={active?.run} references={references}/>}
          </section>
        </div>
      </div>
      <ChatDirectory/>
    </header>
    <RunControls channel={channel}/>
    <ChatLog channel={channel} run={active?.run} node={!!node}/>
    <div className="compose" aria-busy={reading}>
      <Attachments items={channel.attachments} remove={id=>{
        edit(()=>{channel.attachments=channel.attachments?.filter(item=>item.id!==id)})
        box.current?.focus({preventScroll:true})
      }}/>
      <textarea ref={box} rows={1} aria-label={translate('chat.messageInput')} placeholder={translate('chat.messagePlaceholder',{agent})}
        aria-keyshortcuts="Control+O Meta+O" aria-describedby={attachmentHint}
        value={channel.draft} onChange={e=>edit(()=>{channel.draft=e.target.value})}
        onPaste={event=>{
          const images=Array.from(event.clipboardData.files).filter(file=>file.type.startsWith('image/'))
          if(images.length){event.preventDefault();void attach(channel,images)}
        }}
        onKeyDown={e=>{
          if(e.nativeEvent.isComposing||e.keyCode===229)return
          const modifier=e.ctrlKey||e.metaKey
          if(modifier&&!e.altKey&&!e.shiftKey&&e.key.toLowerCase()==='o'){
            e.preventDefault()
            if(!e.repeat&&upload.current){
              pickerChannel.current=channel
              upload.current.click()
            }
          }else if(e.key==='Enter'&&!e.shiftKey&&(w.settings.send==='enter'||modifier)){
            e.preventDefault()
            if(!e.repeat)submit()
          }
        }}/>
      {available?.[agent]===false&&<small className="agent-status amber" role="status">{translate('chat.cliUnavailable',{agent})}</small>}
      <input ref={upload} type="file" hidden multiple onChange={event=>{
        const origin=pickerChannel.current
        pickerChannel.current=undefined
        const files=Array.from(event.currentTarget.files??[])
        event.currentTarget.value=''
        if(origin)return attach(origin,files)
      }}/>
      <div className="row compose-actions">
        <small id={attachmentHint}>{translate('chat.attachmentShortcut')}</small>
        <div className="row compose-send">
          {active?.run&&<StopButton run={active.run}/>}
          <button type="button" className="send" aria-label={active?queueMessage:translate('chat.sendMessage')}
            title={active?queueMessage:translate(w.settings.send==='enter'?'chat.enterShortcut':'chat.modShortcut')}
            disabled={reading||(!channel.draft.trim()&&!channel.attachments?.length)} onClick={submit}><ArrowUp aria-hidden="true"/></button>
        </div>
      </div>
    </div>
  </section>
}
