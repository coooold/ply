import {nodeTitle} from '../domain/flowDefinition.ts'
import {agents,applyConversationOptions,conversationOptionChoices,conversationOptions,models,supportsFast,type AgentOptions} from '../domain/agents.ts'
import {ChatLog,StopButton} from './ChatLog'
import {useLayoutEffect,useRef,useState} from 'react'
import {ArrowUp} from 'lucide-react'
import {label,type Thread} from '../domain/workflow.ts'
import {useI18n} from '../i18n/index.ts'
import {useApp} from './context'
import {Attachments,readAttachment} from './ChatAttachments'
import {chatChannel,editAttachments} from './useChatAttachments'
import './chat.css'

function sizeDraft(box:HTMLTextAreaElement){
  const top=box.scrollTop
  box.style.height='auto'
  box.style.height=box.scrollHeight+'px'
  box.scrollTop=top
}

export function Chat(){
  const app=useApp()
  const {t:translate}=useI18n()
  const {w,r,t,edit,running,send,notify}=app
  const solo=w.chats[w.chat]
  const flow=!solo&&r.activeNode?r.flow:undefined
  const node=flow?.definition.nodes.find(n=>n.id===r.activeNode)
  const channel=chatChannel(app)!
  const box=useRef<HTMLTextAreaElement>(null)
  const upload=useRef<HTMLInputElement>(null)
  const pickerChannel=useRef<Thread>(undefined)
  const [reads,setReads]=useState(()=>new Map<Thread,number>())
  const reading=reads.has(channel)
  const run=running.find(job=>job.channel===channel)?.run
  const options=conversationOptions(channel)
  const {agent}=options
  const choices=conversationOptionChoices(channel)[agent]
  const canUseFast=supportsFast(options)
  const title=solo?(solo.untitled?translate('sidebar.untitled'):solo.title):flow&&node?nodeTitle(flow.definition,node,translate):label(t)
  const canSend=!!channel.draft.trim()||!!channel.attachments?.length
  useLayoutEffect(()=>{
    box.current!.scrollTop=0
    if(solo&&!solo.messages.length&&!solo.draft&&!solo.attachments?.length)
      box.current?.focus({preventScroll:true})
  },[channel,solo])
  useLayoutEffect(()=>{
    const field=box.current!
    let width=field.getBoundingClientRect().width
    const observer=new ResizeObserver(()=>{
      const nextWidth=field.getBoundingClientRect().width
      if(nextWidth===width)return
      width=nextWidth
      sizeDraft(field)
    })
    observer.observe(field)
    return ()=>observer.disconnect()
  },[])
  useLayoutEffect(()=>{sizeDraft(box.current!)},[channel.draft,channel])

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
    <ChatLog channel={channel} run={run}/>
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
      <div className="compose-options">
        <select aria-label={translate('chat.agent')} title={translate('chat.agent')} value={agent} onChange={event=>{
          const next=agents.find(agent=>agent===event.currentTarget.value)
          if(next)configure({agent:next})
        }}>
          {agents.map(agent=><option key={agent} value={agent}>{agent}</option>)}
        </select>
        <select aria-label={translate('chat.model')} title={translate('chat.model')} value={options.model}
          onChange={event=>configure({model:event.currentTarget.value})}>
          {choices.models.map(model=><option key={model} value={model}>
            {model?(models[agent].find(entry=>entry.id===model)?.label??model):translate('chat.cliDefault')}
          </option>)}
        </select>
        <select aria-label={translate('chat.reasoningEffort')} title={translate('chat.reasoningEffort')} value={options.effort??''}
          onChange={event=>configure({effort:choices.efforts.find(effort=>effort===event.currentTarget.value)})}>
          <option value="">{translate('chat.cliDefault')}</option>
          {choices.efforts.map(effort=><option key={effort} value={effort}>{translate(`chat.effort.${effort}`)}</option>)}
        </select>
        <label className="compose-fast">
          <input type="checkbox" aria-label={translate('chat.fast')} checked={options.fast} disabled={!canUseFast}
            onChange={event=>configure({fast:event.currentTarget.checked})}/>
          {translate('chat.fast')}
        </label>
      </div>
      <div className="compose-send">
        {run&&<StopButton run={run}/>}
        <button type="button" className="send" aria-label={translate('chat.sendMessage')}
          title={translate(w.settings.send==='enter'?'chat.enterShortcut':'chat.modShortcut')}
          disabled={reading||!canSend} onClick={submit}><ArrowUp aria-hidden="true"/></button>
      </div>
    </div>
  </section>
}
