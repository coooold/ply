import {nodeTitle} from '../domain/flowDefinition.ts'
import {agents,applyConversationOptions,conversationOptionChoices,conversationOptions,models,supportsFast,type AgentOptions} from '../domain/agents.ts'
import {ChatLog,StopButton} from './ChatLog'
import {useId,useLayoutEffect,useRef,useState} from 'react'
import {ArrowUp,ChevronDown,SlidersHorizontal,Zap,ZapOff} from 'lucide-react'
import {runScope} from '../domain/taskRuns.ts'
import type {Thread} from '../domain/workflow.ts'
import {useI18n} from '../i18n/index.ts'
import {useApp} from './context'
import {Attachments,readAttachment} from './ChatAttachments'
import {activeChatTarget,editAttachments} from './useChatAttachments'
import {ProjectLinks} from './ProjectLinks'
import './chat.css'

function sizeDraft(box:HTMLTextAreaElement){
  const top=box.scrollTop
  // Measure at full width, without either the old height or a scrollbar.
  box.style.overflowY='hidden'
  box.style.height='auto'
  box.style.height=box.scrollHeight+'px'
  // CSS caps the height; only restore scrolling if the content really exceeds it.
  const overflow=box.scrollHeight>box.clientHeight
  if(overflow)box.style.overflowY='auto'
  box.scrollTop=overflow?top:0
}

function positionConfiguration(panel:HTMLElement,trigger:HTMLButtonElement){
  const anchor=trigger.getBoundingClientRect()
  panel.style.setProperty('--compose-anchor-left',anchor.left+'px')
  panel.style.setProperty('--compose-anchor-top',anchor.top+'px')
}

export function Chat(){
  const app=useApp()
  const {t:translate}=useI18n()
  const {w,edit,running,send,notify}=app
  const target=activeChatTarget(app)!
  const {channel,solo,request}=target
  const definition=request?.flow?.definition
  const node=target.node&&definition?.nodes.find(n=>n.id===target.node)
  const projects=runScope(target)
  const box=useRef<HTMLTextAreaElement>(null)
  const upload=useRef<HTMLInputElement>(null)
  const configurationId=useId()
  const configuration=useRef<HTMLElement>(null)
  const trigger=useRef<HTMLButtonElement>(null)
  const agentField=useRef<HTMLSelectElement>(null)
  const pickerChannel=useRef<Thread>(undefined)
  const [reads,setReads]=useState(()=>new Map<Thread,number>())
  const reading=reads.has(channel)
  const run=running.find(job=>job.channel===channel)?.run
  const options=conversationOptions(channel)
  const {agent}=options
  const choices=conversationOptionChoices(channel)[agent]
  const canUseFast=supportsFast(options)
  const FastIcon=canUseFast?Zap:ZapOff
  const fastStatus=translate(canUseFast?(options.fast?'chat.fastOn':'chat.fastOff'):'chat.fastUnavailable')
  const fastStatusId=configurationId+'-fast'
  const fastIcon=<FastIcon aria-hidden="true" fill={options.fast?'currentColor':'none'}/>
  const configurationLabel=translate('chat.configuration')
  const cliDefault=translate('chat.cliDefault')
  const modelLabel=(model:string)=>model?(models[agent].find(entry=>entry.id===model)?.label??model):cliDefault
  const effortLabel=(effort:AgentOptions['effort'])=>effort?translate(`chat.effort.${effort}`):cliDefault
  const summary=translate('chat.configurationSummary',{agent,model:modelLabel(options.model),
    effort:effortLabel(options.effort)})
  const title=solo?.untitled?translate('sidebar.untitled'):definition&&node?nodeTitle(definition,node,translate):target.title
  const canSend=!!channel.draft.trim()||!!channel.attachments?.length
  useLayoutEffect(()=>{
    box.current!.scrollTop=0
    if(solo&&!solo.messages.length&&!solo.draft&&!solo.attachments?.length)
      box.current?.focus({preventScroll:true})
  },[channel,solo])
  useLayoutEffect(()=>{
    const panel=configuration.current
    const dismiss=()=>{
      if(panel?.matches(':popover-open'))panel.hidePopover()
    }
    window.addEventListener('blur',dismiss)
    return ()=>{
      window.removeEventListener('blur',dismiss)
      dismiss()
    }
  },[channel])
  useLayoutEffect(()=>{
    const field=box.current!
    const panel=configuration.current!
    const button=trigger.current!
    const reposition=()=>{
      if(panel.matches(':popover-open'))positionConfiguration(panel,button)
    }
    let width=0
    const observer=new ResizeObserver(()=>{
      const nextWidth=field.getBoundingClientRect().width
      if(nextWidth===width)return
      width=nextWidth
      sizeDraft(field)
      reposition()
    })
    observer.observe(field)
    window.addEventListener('resize',reposition)
    return ()=>{
      observer.disconnect()
      window.removeEventListener('resize',reposition)
    }
  },[])
  useLayoutEffect(()=>{sizeDraft(box.current!)},[channel.draft,channel,w.settings.text,solo])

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
    if(reading||!canSend)return
    void send(channel)
    box.current?.focus({preventScroll:true})
  }
  function configure(patch:Partial<AgentOptions>){
    edit(()=>{channel.composer=applyConversationOptions(channel,patch)})
  }
  return <section id="workspace-chat" className="chat session-chat" aria-label={title}>
    <ChatLog channel={channel} run={run} node={!!target.node||!!target.task}/>
    <div className="compose" aria-busy={reading}>
      <Attachments items={channel.attachments} remove={id=>{
        edit(()=>{channel.attachments=channel.attachments?.filter(item=>item.id!==id)})
        box.current?.focus({preventScroll:true})
      }}/>
      <textarea ref={box} rows={1} aria-label={translate('chat.messageInput')} placeholder={translate('chat.messagePlaceholder',{agent})}
        aria-keyshortcuts="Control+O Meta+O"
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
      <input ref={upload} type="file" hidden multiple onChange={event=>{
        const origin=pickerChannel.current
        pickerChannel.current=undefined
        const files=Array.from(event.currentTarget.files??[])
        event.currentTarget.value=''
        if(origin)return attach(origin,files)
      }}/>
      {(projects.length>0||solo)&&<div className="compose-projects">
        {projects.length>0&&<ul className="compose-project-list" role="list" aria-label={translate('sidebar.linkedList')} tabIndex={0}>
          {projects.map(project=><li key={project.root??project.name} title={project.name}>{project.name}</li>)}
        </ul>}
        {solo&&<ProjectLinks target={solo} mode="add"/>}
      </div>}
      <span id={fastStatusId} hidden>{fastStatus}</span>
      <button ref={trigger} type="button" className="compose-config-trigger" popoverTarget={configurationId}
        aria-label={configurationLabel} aria-describedby={fastStatusId} aria-haspopup="dialog"
        title={`${configurationLabel} · ${summary} · ${fastStatus}`}
        onMouseDown={event=>{
          if(configuration.current?.matches(':popover-open'))event.preventDefault()
        }}>
        <SlidersHorizontal aria-hidden="true"/><span>{summary}</span>{fastIcon}<ChevronDown aria-hidden="true"/>
      </button>
      <section ref={configuration} id={configurationId} popover="auto" className="compose-config"
        role="dialog" aria-label={configurationLabel}
        onMouseDown={event=>{
          // Keep focus inside when clicking outside a field.
          if(!(event.target instanceof HTMLSelectElement||event.target instanceof HTMLInputElement))event.preventDefault()
        }}
        onBlur={event=>{
          if(!event.currentTarget.contains(event.relatedTarget)&&event.currentTarget.matches(':popover-open'))
            event.currentTarget.hidePopover()
        }}
        onBeforeToggle={event=>{
          if(event.newState==='open'&&trigger.current)positionConfiguration(event.currentTarget,trigger.current)
        }}
        onToggle={event=>{
          if(event.newState==='open')agentField.current?.focus({preventScroll:true})
        }}>
        <label className="compose-config-field">
          <span>{translate('chat.agent')}</span>
          <select ref={agentField} aria-label={translate('chat.agent')} value={agent} onChange={event=>{
            const next=agents.find(agent=>agent===event.currentTarget.value)
            if(next)configure({agent:next})
          }}>
            {agents.map(agent=><option key={agent} value={agent}>{agent}</option>)}
          </select>
        </label>
        <label className="compose-config-field">
          <span>{translate('chat.model')}</span>
          <select aria-label={translate('chat.model')} value={options.model}
            onChange={event=>configure({model:event.currentTarget.value})}>
            {choices.models.map(model=><option key={model} value={model}>{modelLabel(model)}</option>)}
          </select>
        </label>
        <label className="compose-config-field">
          <span>{translate('chat.reasoningEffort')}</span>
          <select aria-label={translate('chat.reasoningEffort')} value={options.effort??''}
            onChange={event=>configure({effort:choices.efforts.find(effort=>effort===event.currentTarget.value)})}>
            <option value="">{cliDefault}</option>
            {choices.efforts.map(effort=><option key={effort} value={effort}>{effortLabel(effort)}</option>)}
          </select>
        </label>
        <label className="compose-fast" title={fastStatus}>
          <input type="checkbox" aria-label={translate('chat.fast')} aria-describedby={fastStatusId}
            checked={options.fast} disabled={!canUseFast}
            onChange={event=>configure({fast:event.currentTarget.checked})}/>
          {fastIcon}
        </label>
      </section>
      <div className="compose-send">
        {run&&<StopButton run={run}/>}
        <button type="button" className="send" aria-label={translate('chat.sendMessage')}
          title={translate(w.settings.send==='enter'?'chat.enterShortcut':'chat.modShortcut')}
          disabled={reading||!canSend} onClick={submit}><ArrowUp aria-hidden="true"/></button>
      </div>
    </div>
  </section>
}
