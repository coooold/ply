import {agents,efforts,models,supportsFast,type Agent,type AgentOptions,type Effort} from '../domain/agents.ts'
import {ChatDirectory} from './ChatDirectory'
import {ChatLog,StopButton} from './ChatLog'
import {ChatInsights} from './ChatInsights'
import {useComposerPopover} from './useComposerPopover'
import {useEffect,useId,useLayoutEffect,useRef,useState} from 'react'
import {ArrowUp,ChevronDown,Info,MessageSquare,Paperclip,Zap} from 'lucide-react'
import type {ChatAttachment} from '../domain/chatAttachments.ts'
import {label} from '../domain/workflow.ts'
import {newRequestInput} from '../domain/conversation.ts'
import {executionContext,soloContext} from '../domain/chatContext.ts'
import {runScope} from '../domain/taskRuns.ts'
import {defaultsFor} from './sessionActions'
import {useApp} from './context'
import {Attachments,readAttachment} from './ChatAttachments'
import {chatChannel,editAttachments} from './useChatAttachments'
import {RunControls} from './RunControls'
import './chat.css'

export function Chat(){
  const app=useApp()
  const {w,r,t,edit,running,send,modal,available,showNode,notify}=app
  const solo=w.chats[w.chat]
  const flow=!solo&&r.activeNode?r.flow:undefined
  const node=flow?.definition.nodes.find(n=>n.id===r.activeNode)
  const current=flow?.definition.nodes.find(n=>n.id===flow.current)
  const channel=chatChannel(app)!
  const box=useRef<HTMLTextAreaElement>(null)
  const upload=useRef<HTMLInputElement>(null)
  const [reading,read]=useState(0)
  const planningNode=node&&node.id===flow?.definition.nodes[0]?.id
  const active=running.find(job=>job.channel===channel||planningNode&&job.channel===r.talk)
  const task=!solo&&!node?t:undefined
  const primary=task&&runScope({request:r,task,channel,title:label(task)}).find(project=>
    project.root&&!w.projects?.some(registered=>registered.root===project.root&&registered.folder))?.root
  const references=solo?soloContext(w,solo):node?executionContext(w,r,node.id):task?
    executionContext(w,r,task,task.scopedProject&&r.primaryRoot!==primary):[]
  const defaults=(agent:Agent)=>defaultsFor(channel,agent)
  const options=channel.composer??defaults(channel.agent)
  const modelChoices=models[options.agent]
  const modelChoice=modelChoices.find(({id})=>id===options.model)
  const modelLabel=modelChoice?.label??(options.model||'CLI 默认')
  const fastAvailable=supportsFast(options)
  const fastOn=fastAvailable&&options.fast
  const fastState=!fastAvailable?'当前模型不支持':fastOn?'已开启':'已关闭'
  const settingsDisabled=!!active
  const settings=useComposerPopover(channel,settingsDisabled)
  const details=useComposerPopover(channel)
  const detailsId=useId()
  function choose(next:AgentOptions){
    edit(()=>{channel.composer={...next,fast:next.fast&&supportsFast(next)}})
  }
  const title=solo?.title??node?.title??label(t)
  useLayoutEffect(()=>{
    if(solo&&!solo.messages.length&&!solo.draft&&!solo.attachments?.length)
      box.current?.focus({preventScroll:true})
  },[solo])
  useEffect(()=>{const el=box.current;if(el){el.style.height='auto';el.style.height=el.scrollHeight+'px'}},[channel.draft,channel])
  function insert(text:string,quote:boolean,attachments?:ChatAttachment[]){
    if(attachments?.length)editAttachments(app,channel,attachments)
    const draft=channel.draft
    const value=quote?text.split('\n').map(line=>'> '+line).join('\n')+'\n\n':text
    const next=quote?value+draft:[draft,value].filter(Boolean).join('\n\n')
    edit(()=>{channel.draft=next})
    const el=box.current!
    el.focus()
    requestAnimationFrame(()=>{
      if(el.value===next)el.setSelectionRange(quote?next.length:next.length-value.length,next.length)
    })
  }
  async function attach(files:File[]){
    if(!files.length)return
    read(current=>current+1)
    try{
      for(const file of files){
        try{editAttachments(app,channel,[await readAttachment(file)])}
        catch(error){notify('无法添加 '+(file.name||'剪贴板图片')+' · '+String(error))}
      }
    }finally{read(current=>current-1)}
  }
  function submit(){
    if(reading||(!channel.draft.trim()&&!channel.attachments?.length))return
    const create=solo&&!active&&!channel.attachments?.length&&newRequestInput(channel.draft.trim())
    if(create)return modal('newRequest',create[1].trim())
    void send(channel)
    box.current?.focus()
  }
  return <section id="workspace-chat" className="chat session-chat" aria-label={title}>
    <div className="row chatHead"><MessageSquare aria-hidden="true"/><b title={title}>{title}</b>
      {node&&<small className="node-context" title={r.title}>{r.title}</small>}
      {node&&current&&current!==node&&<button className="blue node-current" title={'当前 · '+current.title} onClick={()=>showNode(r,current.id)}>当前 · {current.title}</button>}
      {node&&!current&&<small className="green">流程已完成</small>}
      <div className="chat-insights-anchor" {...details.containerProps}>
        <button type="button" className="chat-insights-toggle" {...details.triggerProps}
          aria-label="会话详情" aria-controls={detailsId} title="会话详情"
          onClick={event=>{
            event.currentTarget.focus({preventScroll:true})
            details.triggerProps.onClick()
          }}>
          <Info aria-hidden="true"/>
        </button>
        <section className="chat-insights" id={detailsId} aria-label="会话详情" hidden={!details.open}>
          {details.open&&<ChatInsights channel={channel} run={active?.run} references={references}/>}
        </section>
      </div>
    </div>
    <ChatDirectory/>
    <div className="chat-controls">
      <RunControls channel={channel}/>
    </div>
    <ChatLog channel={channel} run={active?.run} node={!!node} insert={insert}/>
    <div className="compose" aria-busy={reading>0}>
      <Attachments items={channel.attachments} remove={id=>edit(()=>{
        channel.attachments=channel.attachments?.filter(item=>item.id!==id)
      })}/>
      <textarea ref={box} rows={1} aria-label="输入消息" placeholder={'给 '+options.agent+' 发送消息…'}
        value={channel.draft} onChange={e=>edit(()=>{channel.draft=e.target.value})}
        onPaste={event=>{
          const images=Array.from(event.clipboardData.files).filter(file=>file.type.startsWith('image/'))
          if(images.length){event.preventDefault();void attach(images)}
        }}
        onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing&&e.keyCode!==229&&(w.settings.send==='enter'||e.ctrlKey||e.metaKey)){e.preventDefault();if(!e.repeat)submit()}}}/>
      {available?.[options.agent]===false&&<small className="agent-status amber" role="status">未找到 {options.agent} CLI</small>}
      <div className="row compose-actions">
        <div className="agent-options" {...settings.containerProps}>
          <button type="button" className="agent-toggle" {...settings.triggerProps} disabled={settingsDisabled}
            aria-label="发送设置" aria-controls="agent-settings"
            title={[options.agent,modelLabel,options.effort,'Fast '+fastState].join(' · ')}>
            {options.agent}
            <span className="agent-model">· {modelChoice?.label.replace(/^Claude /,'')??modelLabel}</span>
            <span className="agent-effort">· {options.effort}</span>
            {fastOn&&<Zap className="blue" aria-hidden="true"/>}
            <ChevronDown aria-hidden="true"/>
          </button>
          <fieldset className="agent-settings" id="agent-settings" aria-label="发送设置" hidden={!settings.open} disabled={settingsDisabled}>
            <label>Agent
              <select aria-label="会话 Agent" value={options.agent} onChange={e=>choose(defaults(e.target.value as Agent))}>
                {agents.map(agent=><option key={agent}>{agent}</option>)}
              </select>
            </label>
            <label>模型
              <select aria-label="模型" title={modelLabel} value={options.model} onChange={e=>choose({...options,model:e.target.value})}>
                <option value="">CLI 默认</option>
                {modelChoices.map(({id,label})=><option key={id} value={id}>{label}</option>)}
                {options.model&&!modelChoice&&<option>{options.model}</option>}
              </select>
            </label>
            <label>推理强度
              <select aria-label="推理强度" value={options.effort} onChange={e=>choose({...options,effort:e.target.value as Effort})}>
                {efforts[options.agent].map(effort=><option key={effort}>{effort}</option>)}
              </select>
            </label>
            <label className="prefField agent-fast" title={fastAvailable?'切换 Fast 模式':'请选择支持 Fast 的 Claude Opus 模型'}>
              <span><Zap aria-hidden="true"/> Fast</span>
              <small>{fastState}</small>
              <input type="checkbox" role="switch" aria-label="Fast" checked={fastOn} disabled={!fastAvailable}
                onChange={e=>choose({...options,fast:e.target.checked})}/>
            </label>
          </fieldset>
        </div>
        <div className="row compose-send">
          <input ref={upload} type="file" hidden multiple onChange={event=>{
            const files=Array.from(event.target.files??[])
            event.target.value=''
            void attach(files)
          }}/>
          <button type="button" className="chat-attach" aria-label="添加附件" title="添加文件或图片" onClick={()=>upload.current?.click()}>
            <Paperclip aria-hidden="true"/>
          </button>
          {active?.run&&<StopButton run={active.run}/>}
          <button type="button" className="send" aria-label={active?'加入发送队列':'发送消息'}
            title={active?'加入发送队列':w.settings.send==='enter'?'Enter 发送 · Shift + Enter 换行':'⌘ / Ctrl + Enter 发送 · Enter 换行'}
            disabled={!!reading||(!channel.draft.trim()&&!channel.attachments?.length)} onClick={submit}><ArrowUp aria-hidden="true"/></button>
        </div>
      </div>
    </div>
  </section>
}
