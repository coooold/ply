import {useApp} from './context'
import {done,label,taskEvidenceText,taskReasonText,waiting,type Thread} from '../domain/workflow.ts'
import {blocked,inbox,targets} from '../domain/taskRuns.ts'
import {nodeTitle} from '../domain/flowDefinition.ts'
import {useI18n} from '../i18n/index.ts'
import {statusLabel} from './statusLabel'
import {attachmentDisplayName} from '../domain/chatAttachments.ts'
import {qualityTurnText} from '../domain/automation.ts'
import {testReportOutput} from '../domain/testReports.ts'
import './run-controls.css'

export function RunControls({channel}:{channel:Thread}){
  const {w,r,t,running}=useApp()
  const {t:tr}=useI18n()
  const request=w.chat<0?r:undefined
  const task=request&&!request.activeNode?t:undefined
  const item=targets(w).find(target=>target.channel===channel)
  const dependencies=task?waiting(r,task):[]
  const queue=channel.queue??[]
  const reason=item&&blocked(item,tr)
  const criteria=task?.acceptanceCriteria??[]
  const taskReason=taskReasonText(task?.reason,tr)
  const evidence=task&&taskEvidenceText(task,tr)
  const quality=task?.talk.active?.turn.quality?.kind
  const waitingForDependencies=tr('chat.waitingAcceptance',{tasks:dependencies.map(task=>'T'+task.id).join(', ')})
  const status=reason||tr(channel.active?'chat.afterCurrentTurn':'chat.waitingSlot')
  const tasks=request?.tasks.filter(task=>task.kind!=='设计')??[]
  const accepted=tasks.filter(done).length
  const issue=request&&inbox(w).find(item=>item.request===request)
  const flow=request?.flow
  const node=flow?.definition.nodes.find(n=>n.id===flow.current)
  const pending=request?.gitFlow?.autoMerge&&request.gitFlow.merge&&!request.gitFlow.completed
  const active=tasks.filter(task=>task.talk.active)
  const delivery=request?.paused?tr('sidebar.state.paused'):issue?(issue.task?'T'+issue.task.id+' · ':'')+statusLabel(issue.reason,tr):
    request?.needsPlan?tr(running.some(job=>job.channel===request.talk)?'chat.planning':'chat.waitingRun'):
    accepted<tasks.length?(active.length?active.map(task=>'T'+task.id+' '+statusLabel(task.talk.active?.turn.quality?.kind??task.phase,tr)).join(', '):tr('chat.waitingRun')):
    flow&&node?nodeTitle(flow.definition,node,tr):tr(pending?'sidebar.state.merge':request?.gitFlow?.completed==='merged'?'chat.merged':'chat.archived')
  return <div className="run-controls">
    {request?.autoDeliver&&<div className="run-row"><span role="status" className={issue||request.paused?'amber':!node&&!pending?'green':'blue'}
      title={issue?.title||delivery}>{tr('chat.autoDelivery')}{tasks.length?' · '+accepted+'/'+tasks.length:''} · {delivery}</span></div>}
    {request?.activeNode==='plan'&&!request.autoDeliver&&tasks.length>0&&<div className="run-row">
      <span>{tr('chat.planProgress',{accepted,total:tasks.length})}</span>
    </div>}
    {request?.gitFlow?.mergeError&&<div className="run-row"><span className="amber" title={request.gitFlow.mergeError}>{request.gitFlow.mergeError}</span></div>}
    {request?.planError&&<div className="run-row"><span className="amber" title={request.planError}>{request.planError}</span></div>}
    {channel.awaitingReply&&<div className="run-row"><span className="amber" title={channel.awaitingReply}>{tr('sidebar.state.awaitingReply')}</span></div>}
    {task&&<div className="run-row"><span title={evidence||taskReason||task.result}>
      {[statusLabel(task.phase,tr),'v'+task.rev,request?.paused&&tr('sidebar.state.paused'),
        channel.pending?tr('sidebar.state.confirm'):task.draft&&tr('sidebar.state.takeover')].filter(Boolean).join(' · ')}
    </span></div>}
    {quality&&!request?.autoDeliver&&<div className="run-row"><span className="blue">{tr('chat.autoQuality',{phase:statusLabel(quality,tr)})}</span></div>}
    {task?.changesError&&<div className="run-row"><span className="amber" title={task.changesError}>{task.changesError}</span></div>}
    {taskReason&&<div className="run-row"><span className="amber" title={taskReason}>{taskReason}</span></div>}
    {dependencies.length>0&&!queue.length&&<div className="run-row"><span title={dependencies.map(label).join('、')}>
      {waitingForDependencies}
    </span></div>}
    {(task?.description||criteria.length>0)&&<details className="task-scope">
      <summary>{tr('chat.taskScope')}</summary>
      {task?.description&&<p>{task.description}</p>}
      {criteria.length>0&&<ul>{criteria.map((criterion,index)=><li key={index}>{criterion}</li>)}</ul>}
    </details>}
    {task?.run&&task.run.rev===task.rev&&<details><summary className={task.run.passed?'green':'amber'}>
      {tr(task.run.passed?'chat.testPassed':'sidebar.state.testFailed')} · {task.run.runner||tr('chat.localProjectTest')}</summary>
      <pre>{testReportOutput(task.run,tr)}</pre></details>}
    {task&&(task.phase==='验收'||done(task))&&<div className="run-row"><span title={evidence}>
      {tr('chat.reviewPassed',{version:task.rev})}{evidence&&' · '+evidence}</span></div>}
    {queue.length>0?<details><summary className="amber">{tr('chat.queueCount',{count:queue.length})} · {status}</summary><ul>
      {queue.map(turn=>{
        const item=turn.attachments?.[0]
        return <li key={turn.id}>{turn.quality?qualityTurnText(turn.quality.kind,tr)+' · v'+turn.quality.rev:
          turn.text||(item&&attachmentDisplayName(item,()=>tr('chat.clipboardImage')))}</li>
      })}
    </ul></details>:channel.hold&&<div className="run-row"><span className="amber">{status}</span></div>}
  </div>
}
