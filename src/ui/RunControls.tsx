import {Delivery} from './Delivery'
import {matchesVersion,reviewTask,testTask} from '../domain/automation.ts'
import {defaultsFor} from './sessionActions'
import {snapshot} from '../platform/taskChanges.ts'
import {useEffect,useState} from 'react'
import {ChevronDown,ChevronUp,FileDiff,Play,X} from 'lucide-react'
import {useApp} from './context'
import {advance,waiting,done,get,label,reject,needsProjectTests,recordRun,type Thread,type Task} from '../domain/workflow.ts'
import {attachmentError} from '../domain/chatAttachments.ts'
import {blocked,inbox,targets,visit} from '../domain/taskRuns.ts'
import {openTaskSession} from '../domain/sessionEditor.ts'
import {usePlanning} from './usePlanning'
import {send as decide} from '../domain/conversation.ts'
import {projectOperation,runTests,type Runner} from '../platform/projects'
import {syncPlans} from '../application/planActions.ts'
import {persistAgentHandoff} from '../application/agentHandoff.ts'
import './run-controls.css'

export function RunControls({channel}:{channel:Thread}){
  const {w,r,t,edit,send}=useApp()
  const task=w.chat<0&&r&&!r.activeNode?t:undefined
  return <div className="run-controls">
    {w.chat<0&&r?.autoDeliver&&<DeliveryProgress channel={channel}/>}
    {w.chat<0&&r?.gitFlow?.mergeError&&<div className="run-row"><span className="amber" title={r.gitFlow.mergeError}>{r.gitFlow.mergeError}</span><button onClick={()=>document.querySelector<HTMLElement>('.sidebar-request:has(.current-request) .project-links')?.showPopover()}>处理合并</button></div>}
    {w.chat<0&&r?.planError&&<PlanIssue/>}
    {channel.awaitingReply&&<div className="run-row"><span className="amber" title={channel.awaitingReply}>等待你的回复</span>
      {r?.autoDeliver&&r.activeNode&&w.chat<0?<button onClick={()=>void send(channel,'请根据当前项目和已有回复重新核对阻塞项，条件满足后继续推进。')}>重新核对</button>:
        <button onClick={()=>edit(()=>{delete channel.awaitingReply})}>标为已处理</button>}</div>}
    {task&&<TaskBar key={w.active+'-'+task.id} task={task}/>}
    {w.chat<0&&r?.activeNode==='plan'&&!r.autoDeliver&&<PlanButton/>}
    <QueueControls channel={channel}/>
  </div>
}
function DeliveryProgress({channel}:{channel:Thread}){
  const {r,w,edit,running}=useApp()
  const tasks=r.tasks.filter(t=>t.kind!=='设计')
  const completed=tasks.filter(done).length
  const issue=inbox(w).find(item=>item.request===r)
  const active=tasks.filter(t=>t.talk.active)
  const node=r.flow?.definition.nodes.find(n=>n.id===r.flow?.current)
  const progress=tasks.length?' · '+completed+'/'+tasks.length:''
  const pending=r.gitFlow?.autoMerge&&r.gitFlow.merge&&!r.gitFlow.completed
  const status=r.paused?'已暂停':issue?((issue.task?'T'+issue.task.id+' · ':'')+issue.reason):
    r.needsPlan?(running.some(job=>job.channel===r.talk)?'生成方案中':'等待执行'):
    completed<tasks.length?(active.length?active.map(t=>'T'+t.id+' '+(t.talk.active?.turn.quality?.kind??t.phase)).join('、'):'等待执行'):
    node?.title??(pending?'等待合并':r.gitFlow?.completed==='merged'?'已合并':'已归档')
  return <div className="run-row">
    <span role="status" className={issue||r.paused?'amber':!node&&!pending?'green':'blue'} title={issue?.title||status}>自动交付{progress} · {status}</span>
    {r.paused?<button onClick={()=>edit(()=>{r.paused=false})}>恢复需求</button>:
      issue&&issue.channel!==channel?<button onClick={()=>edit(()=>visit(w,issue))}>去处理</button>:null}
    <Delivery/>
  </div>
}
function PlanIssue(){
  const {r,edit,running,locked,exclusive,loadProject}=useApp()
  const generate=usePlanning()
  const root=r.primaryRoot??r.projectRoots?.[0]
  const needsSync=!r.needsPlan&&!!root
  function retrySync(root:string){
    void exclusive(async()=>{
      const applies=()=>(r.primaryRoot??r.projectRoots?.[0])===root
      try{
        await syncPlans(r,edit)
        await persistAgentHandoff(r)
        await loadProject(root,true)
        if(applies())edit(()=>{delete r.planError})
      }catch(error){
        if(applies())edit(()=>{r.planError='方案已保存在工作区，项目同步失败。'+String(error)})
      }
    })
  }
  return <div className="run-row">
    <span className="amber" title={r.planError}>{r.planError}</span>
    {r.needsPlan&&<button disabled={r.paused||running.some(j=>j.channel===r.talk)} onClick={()=>void generate(r)}>重试方案</button>}
    {needsSync?<button className="blue" disabled={locked} onClick={()=>retrySync(root)}>重试方案同步</button>:
      <button onClick={()=>edit(()=>{delete r.planError})}>标为已处理</button>}
  </div>
}
function PlanButton(){
  const {r,enqueuePlan}=useApp()
  return r.tasks.some(t=>t.kind==='开发')?<div className="run-row">
    <span>开发计划 · {r.tasks.filter(t=>t.kind==='开发'&&done(t)).length} / {r.tasks.filter(t=>t.kind==='开发').length} 已验收</span>
    <Delivery/>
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
      {!turn.quality&&<button title="移回输入框" onClick={()=>edit(()=>{
        const merged=[...new Map([...c.attachments??[],...turn.attachments??[]].map(a=>[a.id,a])).values()]
        const error=attachmentError(merged)
        if(error)throw Error(error)
        queue.splice(i,1)
        c.draft=[c.draft,turn.text].filter(Boolean).join('\n')
        if(merged.length)c.attachments=merged
      })}>编辑</button>}
      <button aria-label="取消排队" title="取消排队" onClick={()=>edit(()=>{queue.splice(i,1)})}><X/></button>
    </div>)}
  </>
}

function TaskBar({task:t}:{task:Task}){
  const {r,w,edit,showChanges,viewingChanges,send,exclusive}=useApp()
  const [mode,setMode]=useState<'test'|'reject'|''>('')
  const [note,setNote]=useState('')
  useEffect(()=>{setMode('');setNote('')},[t.rev])
  const criteria=t.acceptanceCriteria??[]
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
  const developer=t.talk.composer??defaultsFor(t.talk,t.talk.agent)
  function next(){
    if(accepting&&t.changes?.some(f=>!f.commit)){
      const rev=t.rev
      void exclusive(async()=>{
        const roots=[...new Set(t.changes!.filter(f=>!f.commit).map(f=>f.root))]
        const files=(await Promise.all(roots.map(root=>snapshot(root)))).flat()
        if(t.rev!==rev||t.phase!=='验收')return
        if(!matchesVersion(t,files)){
          edit(()=>{t.changesError='文件已改变，请重新关联变更并审查。'})
          return
        }
        edit(()=>advance(r,t))
      })
      return
    }
    edit(()=>{
      if(!t.files.length&&!t.changes?.length&&!t.result)t.result=[...t.talk.messages].reverse().find(m=>m.from==='Codex'||m.from==='Claude')?.text
      advance(r,t)
      if(review&&t.changes?.length&&t.kind==='开发'&&r.automation?.tests!==false)testTask(t,developer)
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
      {t.kind!=='设计'&&!r.autoDeliver&&<Delivery/>}
      {t.kind!=='设计'&&<button aria-label="任务变更" aria-pressed={viewingChanges===t}
        onClick={()=>showChanges(viewingChanges===t?undefined:t)}><FileDiff/>变更 {t.changes?.length||0}</button>}
      {t.talk.pending?<><button onClick={()=>handle('取消')}>取消</button><button className="blue" onClick={()=>handle('确认')}>
        {t.talk.pending.type==='release'?'确认交还':'确认放弃'}</button></>:
        t.draft?<><button onClick={()=>handle('放弃编辑')}>放弃编辑</button><button className="blue" onClick={()=>handle('交还并送审')}>交还并送审</button></>:null}
      {idle&&<>
        {review&&!!t.changes?.length&&!t.changesError&&<button onClick={()=>edit(()=>reviewTask(r,t,developer,0,true))}>自动审查</button>}
        {testing&&!!t.changes?.length&&<button onClick={()=>edit(()=>testTask(t,developer))}>自动测试</button>}
        {review||testing||accepting?<button onClick={()=>setMode('reject')}>退回</button>:null}
        {testing&&needsProjectTests(t)?<><button onClick={()=>test('node')}>Node 测试</button><button onClick={()=>test('cargo')}>Cargo 测试</button></>:
        testing?<button className="blue" onClick={()=>setMode('test')}>登记测试</button>:
        done(t)?<small className="green">已完成</small>:
        review||accepting||canReview?<button className="blue" onClick={next}>{review?'审查通过':accepting?'确认验收':'送审'}</button>:
        <button className="blue" onClick={()=>void send(t.talk,'请根据需求方案完成当前任务，验证改动并说明结果。',undefined,true)}><Play/>执行任务</button>}
      </>}
    </div>
    {t.talk.active?.turn.quality&&!r.autoDeliver&&<div className="run-row"><span className="blue">正在自动{t.talk.active.turn.quality.kind} · {t.talk.active.turn.quality.kind==='测试'?'本地项目':t.talk.active.turn.options.agent}</span></div>}
    {t.changesError&&<div className="run-row"><span title={t.changesError} className="amber">{t.changesError}</span><button onClick={()=>showChanges(t)}>核对变更</button></div>}
    {idle&&t.reason&&(review||testing)&&<div className="run-row"><span title={t.reason} className="amber">{t.reason}</span><button onClick={()=>void send(t.talk,'根据以下反馈修复并验证当前任务。\n'+t.reason,undefined,true)}>交给 Agent 修复</button></div>}
    {!!deps.length&&!t.talk.queue?.length&&<div className="run-row"><small>等待验收</small>{deps.map(dep=><button className="amber" key={dep.id} title={label(dep)}
      onClick={()=>edit(()=>openTaskSession(w,w.active,get(r,dep.id)))}>T{dep.id}</button>)}</div>}
    {(t.description||criteria.length>0)&&<details className="task-scope">
      <summary>任务范围与验收标准</summary>
      {t.description&&<p>{t.description}</p>}
      {criteria.length>0&&<ul>{criteria.map((criterion,index)=><li key={index}>{criterion}</li>)}</ul>}
    </details>}
    {t.run?.rev===t.rev&&<details><summary className={t.run.passed?'green':'amber'}>{t.run.passed?'测试通过':'测试失败'} · {t.run.runner}</summary><pre>{t.run.output}</pre></details>}
    {(accepting||done(t))&&<div className="run-row"><span title={t.evidence}>v{t.rev} 审查通过 · {t.evidence}</span></div>}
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
