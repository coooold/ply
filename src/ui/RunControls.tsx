import {useState} from 'react'
import {ChevronDown,ChevronUp,FileDiff,Play,X} from 'lucide-react'
import {useApp} from './context'
import {advance,waiting,done,get,label,reject,needsProjectTests,recordRun,type Thread,type Task} from '../domain/workflow.ts'
import {attachmentError} from '../domain/chatAttachments.ts'
import {blocked,targets} from '../domain/taskRuns.ts'
import {openTaskSession} from '../domain/sessionEditor.ts'
import {usePlanning} from './usePlanning'
import {send as decide} from '../domain/conversation.ts'
import {projectOperation,runTests,type Runner} from '../platform/projects'
import './run-controls.css'

export function RunControls({channel}:{channel:Thread}){
  const {w,r,t,edit}=useApp()
  const task=w.chat<0&&r&&!r.activeNode?t:undefined
  return <div className="run-controls">
    {w.chat<0&&r?.planError&&<PlanIssue/>}
    {channel.awaitingReply&&<div className="run-row"><span className="amber" title={channel.awaitingReply}>等待你的回复</span>
      <button onClick={()=>edit(()=>{delete channel.awaitingReply})}>标为已处理</button></div>}
    {task&&<TaskBar key={w.active+'-'+task.id+'-'+task.rev} task={task}/>}
    {w.chat<0&&r?.activeNode==='plan'&&<PlanButton/>}
    <QueueControls channel={channel}/>
  </div>
}
function PlanIssue(){
  const {r,edit,running}=useApp()
  const generate=usePlanning()
  return <div className="run-row">
    <span className="amber" title={r.planError}>{r.planError}</span>
    {r.needsPlan&&<button disabled={r.paused||running.some(j=>j.channel===r.talk)} onClick={()=>void generate(r)}>重试方案</button>}
    <button onClick={()=>edit(()=>{delete r.planError})}>标为已处理</button>
  </div>
}
function PlanButton(){
  const {r,enqueuePlan}=useApp()
  return r.tasks.some(t=>t.kind==='开发')?<div className="run-row">
    <span>开发计划 · {r.tasks.filter(t=>t.kind==='开发'&&done(t)).length} / {r.tasks.filter(t=>t.kind==='开发').length} 已验收</span>
    <button className="blue" onClick={()=>enqueuePlan(r)}><Play/>按依赖执行</button>
  </div>:null
}
function QueueControls({channel:c}:{channel:Thread}){
  const {w,edit,resume}=useApp()
  const [open,toggle]=useState(false)
  const queue=c.queue??[]
  if(!queue.length&&!c.hold)return null
  const item=targets(w).find(t=>t.channel===c)
  const reason=item&&blocked(item)
  return <>
    <div className="run-row">
      {queue.length>0&&<button aria-expanded={open} onClick={()=>toggle(!open)}>排队 {queue.length}{open?<ChevronUp/>:<ChevronDown/>}</button>}
      <span className="amber">{reason||(!c.active?'等待工作区或并发空位':'当前轮结束后继续')}</span>
      {item?.task&&item.request&&waiting(item.request,item.task).map(dep=><button key={dep.id} title={label(dep)}
        onClick={()=>edit(()=>openTaskSession(w,w.requests.indexOf(item.request!),dep))}>查看 T{dep.id}</button>)}
      {c.hold&&<>
        <button className="blue" onClick={()=>resume(c)}>继续执行</button>
        <button onClick={()=>edit(()=>{delete c.interrupted;delete c.hold})}>{queue.length?'跳过本轮':'结束处理'}</button>
      </>}
    </div>
    {open&&queue.map((turn,i)=><div className="run-row queued-turn" key={turn.id}>
      <span title={turn.text}>{turn.options.agent} · {turn.text||turn.attachments?.[0]?.name}</span>
      {i>0&&<button title="提前执行" aria-label="提前执行" onClick={()=>edit(()=>{queue.splice(i,1);queue.unshift(turn)})}><ChevronUp/></button>}
      <button title="移回输入框" onClick={()=>edit(()=>{
        const merged=[...new Map([...c.attachments??[],...turn.attachments??[]].map(a=>[a.id,a])).values()]
        const error=attachmentError(merged)
        if(error)throw Error(error)
        queue.splice(i,1)
        c.draft=[c.draft,turn.text].filter(Boolean).join('\n')
        if(merged.length)c.attachments=merged
      })}>编辑</button>
      <button aria-label="取消排队" title="取消排队" onClick={()=>edit(()=>{queue.splice(i,1)})}><X/></button>
    </div>)}
  </>
}

function TaskBar({task:t}:{task:Task}){
  const {r,w,edit,showChanges,viewingChanges,send,exclusive}=useApp()
  const [mode,setMode]=useState<'test'|'reject'|''>('')
  const [note,setNote]=useState('')
  const deps=waiting(r,t)
  const idle=!t.talk.active&&!t.talk.queue?.length&&!r.paused&&!deps.length&&!t.draft&&!t.talk.pending&&!t.talk.hold
  const review=t.phase==='审查',testing=t.phase==='测试',accepting=t.phase==='验收'
  const canReview=t.files.length||t.result||t.changes?.length||t.talk.messages.some(m=>m.from==='Codex'||m.from==='Claude')
  function handle(command:string){
    void exclusive(async()=>{
      const previous=t.talk.draft
      await projectOperation(w,command)?.()
      edit(()=>{decide(w,command);t.talk.draft=previous})
    })
  }
  function next(){
    edit(()=>{
      if(!t.files.length&&!t.changes?.length&&!t.result)t.result=[...t.talk.messages].reverse().find(m=>m.from==='Codex'||m.from==='Claude')?.text
      advance(r,t)
    })
  }
  function test(runner:Runner){
    void exclusive(async()=>{
      const rev=t.rev
      const result=await runTests(t,runner)
      edit(()=>recordRun(r,t,{...result,rev,runner,at:new Date().toISOString()}))
    })
  }
  return <>
    <div className="run-row">
      <span title={t.evidence||t.reason||t.result}>{t.phase} · v{t.rev}{r.paused?' · 已暂停':''}</span>
      {t.kind!=='设计'&&<button aria-label="任务变更" aria-pressed={viewingChanges===t}
        onClick={()=>showChanges(viewingChanges===t?undefined:t)}><FileDiff/>变更 {t.changes?.length||0}</button>}
      {t.talk.pending?<><button onClick={()=>handle('取消')}>取消</button><button className="blue" onClick={()=>handle('确认')}>
        {t.talk.pending.type==='release'?'确认交还':'确认放弃'}</button></>:
        t.draft?<><button onClick={()=>handle('放弃编辑')}>放弃编辑</button><button className="blue" onClick={()=>handle('交还并送审')}>交还并送审</button></>:null}
      {idle&&<>
        {review||testing||accepting?<button onClick={()=>setMode('reject')}>退回</button>:null}
        {testing&&needsProjectTests(t)?<><button onClick={()=>test('node')}>Node 测试</button><button onClick={()=>test('cargo')}>Cargo 测试</button></>:
        testing?<button className="blue" onClick={()=>setMode('test')}>登记测试</button>:
        done(t)?<small className="green">已完成</small>:
        review||accepting||canReview?<button className="blue" onClick={next}>{review?'审查通过':accepting?'确认验收':'送审'}</button>:
        <button className="blue" onClick={()=>void send(t.talk,'请根据需求方案完成当前任务，验证改动并说明结果。',undefined,true)}><Play/>执行任务</button>}
      </>}
    </div>
    {!!deps.length&&!t.talk.queue?.length&&<div className="run-row"><small>等待验收</small>{deps.map(dep=><button className="amber" key={dep.id} title={label(dep)}
      onClick={()=>edit(()=>openTaskSession(w,w.active,get(r,dep.id)))}>T{dep.id}</button>)}</div>}
    {t.run?.rev===t.rev&&!t.run.passed&&<details><summary className="amber">测试失败</summary><pre>{t.run.output}</pre></details>}
    {accepting&&<div className="run-row"><span title={t.evidence}>v{t.rev} 审查通过 · {t.evidence}</span></div>}
    {idle&&mode&&<form className="run-row" onSubmit={e=>{
      e.preventDefault()
      if(edit(()=>mode==='test'?advance(r,t,note):reject(r,t,note))){setMode('');setNote('')}
    }}>
      <input className="input" autoFocus aria-label={mode==='test'?'测试证据':'退回原因'} required value={note} onChange={e=>setNote(e.target.value)}
        placeholder={mode==='test'?'验证项目及实际结果':'需要修改的内容'}/>
      <button className="blue" type="submit">{mode==='test'?'测试通过':'退回修改'}</button>
      <button type="button" onClick={()=>setMode('')}>取消</button>
    </form>}
  </>
}
