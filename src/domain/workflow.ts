import {createI18n,LocalizedError,type MessageParams} from '../i18n/messages.ts'
import type {Automation,QualityStep,QualityRecord,Contract} from './automation.ts'
import type {ChatAttachment} from './chatAttachments.ts'
import type {FileChange} from '../platform/taskChanges.ts'
import type {AutoTestResult} from '../platform/autoTests.ts'
import {testReportOutput,type TestReportReceipt} from './testReports.ts'
import type {PlanningEvent} from './planning.ts'
import {archived,createFlow,nodeReached,type FlowDefinition,type RequestFlow} from './flowDefinition.ts'
import {defaultCodexModel,type Agent,type AgentOptions} from './agents.ts'
import {incompletePlan,planFiles} from './planFiles.ts'
import {revealPlanTask} from './planTree.ts'
import {basePack,languagePacks,type Locale,type MessageKey} from '../i18n/registry.ts'
import {DEFAULT_EDITOR_THEME,type EditorTheme} from './editorThemes.ts'
export type {Agent} from './agents.ts'
export type {EditorTheme} from './editorThemes.ts'
export type Mode = 'local'
export type Settings = {
  workspace:string, locale:Locale, compact:boolean, stage:boolean, planner:Agent, plannerModel:string,
  chat:Agent, font:number, tabs:number, wrap:boolean,
  numbers:boolean, editorTheme:EditorTheme, send:'enter'|'mod', text:number
}
export const defaultWorkspaceName='本地工作区'
export const defaults=():Settings=>({
  workspace:defaultWorkspaceName,locale:basePack.locale,compact:false,stage:true,
  planner:'Codex',plannerModel:defaultCodexModel,chat:'Codex',
  font:13,tabs:4,wrap:false,numbers:true,editorTheme:DEFAULT_EDITOR_THEME,send:'enter',text:14
})
export type Phase = '设计' | '开发' | '审查' | '测试' | '验收' | '已验收'
export type DocumentPath = {name:string,root?:string,path:string}
export type WorkspaceDocument = DocumentPath & {source:Source}
export type Source = {provisional?:boolean,path:string, text:string, base:string, project?:string, head?:string, branch?:string}
export type EditorTarget = DocumentPath & {diff?:'git'|'request'}
export type EditorTab = EditorTarget & {draft?:string, original?:Source}
export type EditorState = {tabs:EditorTab[], active:number}
export type ChatActionKey=Extract<MessageKey,`chat.action.${string}`>
export type ChatStep = {id:string,title:string,titleKey?:ChatActionKey,detail?:string,status:'running'|'done'|'failed'|'stopped'|'unknown',startedAt?:number,finishedAt?:number}
export type ChatUsage = {inputTokens?:number,outputTokens?:number,cacheReadTokens?:number,cacheWriteTokens?:number,reasoningTokens?:number,costUsd?:number}
export type ChatRound = {startedAt:number,finishedAt?:number,outcome?:'done'|'failed'|'stopped',usage?:ChatUsage}
export type ChatTrace = {agent:Agent,model?:string,steps:ChatStep[],rounds?:ChatRound[],startedAt?:number,duration:number,outcome:'done'|'failed'|'stopped',partial?:string}
export type ChatContextReference = {kind:'方案'|'上游成果'|'项目知识'|'接口约定',label:string,path?:string,version?:number}
export type TaskDecision={rev:number,phase:Phase}&(
  {action:'pass_review'|'pass_review_and_commit'|'reject'}|{action:'accept'}|{action:'record_test',evidence:string}
)
export type QueuedTurn = {
  control?:boolean
  preserveDraft?:true
  editConfirmationId?:string
  acceptanceVersion?:number
  taskDecision?:TaskDecision
  publishOnly?:boolean
  clarificationReply?:string
  clarificationContext?:ClarificationContext
  id:string, at:number, text:string, options:AgentOptions, attachments?:ChatAttachment[],
  retryOf?:number, automatic?:boolean, execute?:boolean, resume?:boolean, quality?:QualityStep
}
export type Checkpoint = {turn:QueuedTurn,index:number,started:number,scope:string,baseline?:FileChange[],steps?:ChatStep[],rounds?:ChatRound[],partial?:string,continueQueue?:true}
export type TaskChange=FileChange & {base:string,baseVersion?:string,commit?:string}
export type TaskChangeComment={id:string,version:number,root:string,path:string,side:'old'|'new',line:number,code:string,text:string,sentAt?:string,resolved?:boolean}
export type TaskChangeCommit={root:string,hash:string,paths:string[],message:string,at:string}
type ManualAcceptance={rev:number,source:'user',at:string}
export type ChatMessage = {turnId?:string,automatic?:boolean,planning?:boolean,quality?:QualityStep['kind'],testReceipt?:TestReportReceipt,attachments?:ChatAttachment[],context?:ChatContextReference[],from:Agent|'我'|'系统',text:string,trace?:ChatTrace,retryOf?:number,suggestedProjects?:SavedProject[]}
export const visibleChatTurn=(turn:Pick<QueuedTurn,'automatic'|'retryOf'|'resume'|'publishOnly'>&{quality?:unknown},node=false)=>
  (node||!turn.automatic)&&!turn.quality&&!turn.resume&&!turn.publishOnly&&turn.retryOf===undefined
export const visibleChatMessage=(message:ChatMessage,node=false)=>
  message.from==='我'?visibleChatTurn(message,node):!message.automatic&&!message.quality

// Older node sessions wrote bare tool receipts as system messages. Only
// suppress known receipt formats when the original turn confirms the action.
const legacyReceiptText=languagePacks.map(pack=>{
  const {t}=createI18n(pack.locale)
  const [advanceBefore,advanceAfter]=t('chat.flow.advanced',{name:'\u0000'}).split('\u0000')
  const [scheduleBefore,scheduleAfter]=t('chat.tool.scheduled',{count:'\u0000'}).split('\u0000')
  return {advanceBefore,advanceAfter,scheduleBefore,scheduleAfter,complete:t('chat.flow.completed'),reordered:t('chat.flow.tasksReordered')}
})
const taskReceiptLine=/^T[1-9]\d* \S.*$/
function legacyNodeReceipt(text:string,steps:ChatStep[]){
  // Older review runs may save a report without advancing or recording a tool step.
  if(/^\.ply\/requirements\/[^/\r\n]+\/review\.html$/.test(text))return true
  const did=(key:ChatActionKey)=>steps.some(step=>step.titleKey===key&&step.status==='done')
  if(did('chat.action.write_plan')&&/^(?:\.ply\/requirements\/[^/\r\n]+\/)?(?:product|technical)\.md · v[1-9]\d*$/.test(text))return true
  const [first,...rest]=text.split('\n')
  if(did('chat.action.create_tasks')&&[first,...rest].every(line=>taskReceiptLine.test(line)))return true
  if(did('chat.action.arrange_tasks')&&legacyReceiptText.some(item=>item.reordered===first)&&rest.every(line=>taskReceiptLine.test(line)))return true
  if(!did('chat.action.advance_node'))return false
  return rest.length<=1&&legacyReceiptText.some(item=>
    (item.complete===first||first.startsWith(item.advanceBefore)&&first.endsWith(item.advanceAfter))&&
    (!rest.length||rest[0].startsWith(item.scheduleBefore)&&rest[0].endsWith(item.scheduleAfter)))
}

export function chatMessageEntries(channel:Thread,node=false){
  let steps:ChatStep[]=[]
  return channel.messages.map((message,index)=>{
    if(message.from==='我')steps=message.trace?.steps??(channel.active?.index===index?channel.active.steps:undefined)??[]
    const visible=visibleChatMessage(message,node)&&
      !(node&&message.from==='系统'&&!message.testReceipt&&legacyNodeReceipt(message.text,steps))
    return {message,index,visible}
  })
}
type ClarificationContext={question:string,impact:string,originalRequest:string}
export type Clarification=ClarificationContext & {
  turnId:string,execute?:boolean,quality?:QualityStep
}
export type Thread = {
  clarification?:Clarification
  deliveryScheduled?:boolean|'cleared'
  awaitingReply?:string, queue?:QueuedTurn[], active?:Checkpoint, interrupted?:Checkpoint, hold?:'失败'|'中断'|'已停止',
  nativeSession?:{id:string,agent:Agent,scope:string}, attachments?:ChatAttachment[],
  editor?:EditorState,pending?:{id:number,rev:number,type:'discard'|'release',draft?:string,scope?:string,confirmationId?:string},agent:Agent, model?:string, composer?:AgentOptions, draft:string, messages:ChatMessage[]}
export type TestRun = Pick<AutoTestResult,'runner'|'passed'|'output'|'diagnostics'> & {rev:number,at:string}
type QualityReasonKey=Extract<MessageKey,'chat.quality.unclearReview'|'chat.quality.noChanges'|'chat.quality.unchangedRepair'|'chat.quality.missingTestCommand'>
export type TaskReason=string|{key:QualityReasonKey,params?:MessageParams,detail?:TaskReason}|{testReport:AutoTestResult}
export type Task = {
  qualityLog?:QualityRecord[]
  changeCheckpoints?:import('./checkpoints.ts').TaskCheckpoint[]
  changes?:TaskChange[],changeComments?:TaskChangeComment[],changeCommits?:TaskChangeCommit[]
  scopedProject?:boolean, result?:string
  root?:string, copyFrom?:string, planningEvents?:PlanningEvent[]
  run?:TestRun, legacyManualAcceptance?:number, manualAcceptance?:ManualAcceptance
  parentId?:number, group?:string
  description?:string, acceptanceCriteria?:string[], goTests?:string[][]
  id:number, name:string, project:string, deps:number[], kind:'设计'|'开发'|'测试',
  phase:Phase, rev:number, files:Source[], view:number|'diff'|'test', tabs:number[],
  draft?:string[], talk:Thread, review?:number, test?:number, accepted?:number,
  evidence?:string, reason?:TaskReason, checks?:string[]
}
const defaultTranslation=createI18n(undefined).t
export function taskReasonText(reason:TaskReason|undefined,translate=defaultTranslation):string|undefined{
  if(!reason||typeof reason==='string')return reason
  if('testReport' in reason)return testReportOutput(reason.testReport,translate)
  return translate(reason.key,reason.params)+(taskReasonText(reason.detail,translate)??'')
}
export const testEvidence=(run:TestRun,translate=defaultTranslation)=>
  translate('chat.quality.testEvidence',{runner:run.runner,at:run.at})
export function taskEvidenceText(task:Task,translate=defaultTranslation){
  const run=task.run
  return run?.rev===task.rev&&run.passed&&task.evidence===testEvidence(run)?
    testEvidence(run,translate):task.evidence
}
export type GitMode='default'|'branch'|'worktree'
export type GitWorkspace={
  projectId:string, projectRoot:string, workspaceRoot:string, defaultBranch:string, branch:string, mode:GitMode
}
export type GitMergeConflict={workspace:GitWorkspace,files:string[]}
export type GitFlow={id:string, mode:GitMode, workspaces:GitWorkspace[], merge:boolean, autoMerge?:boolean, completed?:'merged'|'kept',mergeError?:string,mergeConflicts?:GitMergeConflict[],deliveryHeads?:Record<string,string>}
export type RequirementExecutionMode = 'auto'|'manual'
export type Request = {
  executionMode?:RequirementExecutionMode
  autoTitlePending?:true
  autoDeliver?:boolean
  automation?:Automation
  contracts?:Contract[]
  id?:string
  editor?:EditorState
  flow?:RequestFlow
  activeNode?:string
  gitFlow?:GitFlow
  deliveryHeads?:Record<string,string>
  reviewReport?:{html:string}
  documents?:WorkspaceDocument[]
  primaryRoot?:string
  projects?:string[]
  projectRoots?:(string|null)[]
  brief?:string
  briefContent?:string
  collapsedBranches?:string[]
  fileCollapsed?:string[]
  title:string, tasks:Task[], selected:number, paused:boolean, folded:boolean,
  lastTaskId?:number, planOrder?:number[]
  collapsed:string[], talk:Pick<Thread,'agent'|'model'>
}

export function uniqueRequirementTitle(requests:readonly Request[],text:string,except?:Request){
  const base=Array.from(text.trim().split(/\r?\n/)[0]).slice(0,48).join('')
  let title=base
  for(let n=2;requests.some(r=>r!==except&&r.title===title);n++)title=base+'（'+n+'）'
  return title
}

export type SavedProject = {name:string,root:string,folder?:boolean}
export type ChatProject = {name:string,root?:string}
export type SoloChat = Thread & {title:string, untitled?:boolean, projects?:ChatProject[]}
export type Workspace = {
  panelWidths?:{sidebar?:number,chat?:number}
  knowledge?:Record<string,string>
  editor?:EditorState
  projects?:SavedProject[]
  schema:1, mode:Mode, requests:Request[], active:number, chat:number,
  chats:SoloChat[], limit:number, panel:'需求与任务'|'项目文件'|'收件箱',
  hideChats:boolean, hideInbox:boolean, settings:Settings
}
export function requestProjects(request:Request){
  return request.projects??[...new Set(request.tasks.map(task=>task.project))]
}
export const thread=(agent:Agent='Codex'):Thread=>({agent,draft:'',messages:[]})
export function removeSoloChat(w:Workspace,chat:SoloChat){
  const index=w.chats.indexOf(chat)
  if(index<0)return
  w.chats.splice(index,1)
  if(index<w.chat)w.chat--
  else if(index===w.chat)w.chat=Math.min(index,w.chats.length-1)
}
export const file=(path:string,text='',base=''):Source=>({path,text,base})
export function nextTaskId(r:Request){
  return r.tasks.reduce((last,task)=>Math.max(last,task.id),r.lastTaskId??0)+1
}
export function newTask(r:Request,name:string,project:string,deps:number[],files:Source[],kind:Task['kind']='开发'){
  if(!name.trim()||files.some(f=>!f.path.trim()))throw Error('请补全任务和文件')
  deps.forEach(id=>get(r,id))
  const t:Task={id:nextTaskId(r),name,project,deps:[...new Set(deps)],files,kind,phase:kind==='测试'?'审查':kind,
    talk:{...thread(r.talk.agent),model:r.talk.model},rev:1,view:files.length?0:'diff',tabs:files.map((_,i)=>i)}
  r.tasks.push(t)
  if(kind!=='设计')reopenDelivery(r)
  r.lastTaskId=t.id
  return t
}
export function request(title:string,project:string,settings=defaults(),goal='',criteria='',definition?:FlowDefinition):Request{
  const r:Request={id:crypto.randomUUID(),title,tasks:[],selected:1,paused:false,folded:false,collapsed:[],flow:createFlow(definition),talk:{agent:settings.planner,model:settings.plannerModel}}
  const list=criteria.split('\n').map(x=>x.trim().replace(/^[-*•]\s+/,'')).filter(Boolean).map(x=>'- '+x).join('\n')||'待补充'
  const product=newTask(r,'产品方案设计',project,[],[file(planFiles.product,'# '+title+'\n## 产品目标\n'+(goal.trim()||'待补充')+'\n## 验收条件\n'+list)],'设计')
  const technical=newTask(r,'技术方案设计',project,[1],[file(planFiles.technical,'# '+title+' · 技术方案\n## 实现思路\n待补充\n## 验证范围\n'+list)],'设计')
  product.checks=['产品目标明确','验收条件可验证','文档章节完整']
  technical.checks=['实现思路明确','验证范围覆盖验收条件','方案与产品目标一致']
  return r
}
export function incomplete(t:Task,content=t.files.map(f=>f.text)){
  return t.kind==='设计'&&content.some(incompletePlan)
}
export const checks=(t:Task)=>t.acceptanceCriteria??t.checks??['文件内容完整','符合需求预期','回归验证通过']
export function get(r:Request,id:number){
  const t=r.tasks.find(x=>x.id===id)
  if(!t)throw new LocalizedError('chat.flow.missingTask',{id:String(id)})
  return t
}
export function manualAcceptance(t:Pick<Task,'phase'|'accepted'|'rev'|'manualAcceptance'>){
  const receipt=t.manualAcceptance
  return t.phase==='已验收'&&t.accepted===t.rev&&receipt?.rev===t.rev&&receipt.source==='user'?receipt:undefined
}
// A final review grants execution only for the repairs it creates.
export const taskAutoDelivery=(r:Request,t:Task)=>r.executionMode!=='manual'&&!!(r.autoDeliver||r.flow?.reviewRepairs?.taskIds.includes(t.id))
export const done=(t:Task)=>t.phase==='已验收'&&t.accepted===t.rev&&
  (!!manualAcceptance(t)||(t.review===t.rev&&t.test===t.rev))
export function canOpenFlowNode(r:Request,id:string){
  return !!r.flow&&nodeReached(r.flow,id)&&(id!=='review'||
    !r.tasks.some(t=>t.kind!=='设计'&&(!done(t)||t.talk.active)))
}
export function latestOpenFlowNode(r:Request){
  return r.flow?.definition.nodes.filter(node=>canOpenFlowNode(r,node.id)).at(-1)
}
export const waiting=(r:Request,t:Task)=>t.deps.map(id=>get(r,id)).filter(p=>!done(p)||p.talk?.active||p.talk?.queue?.length||p.talk?.hold||p.talk?.pending||p.talk?.clarification||p.draft)
export const label=(t:Task)=>'T'+t.id+' '+t.name
export function state(r:Request,t:Task){
  if(t.talk.clarification)return '待澄清'
  if(t.talk.pending)return '待确认'
  if(t.draft)return '人工接管'
  if(done(t))return '已完成'
  if(waiting(r,t).length)return '等待依赖'
  if(t.phase==='验收')return '待验收'
  if(r.paused)return '已暂停'
  return '可执行'
}
export function schedule(w:Workspace){
  const rows=w.requests.flatMap((r,index)=>r.tasks.map(t=>({
    index,r,t,status:state(r,t),key:index+'-'+t.id
  })))
  return {rows,pending:rows.filter(x=>['人工接管','待确认','待验收'].includes(x.status))}
}
export function affected(r:Request,t:Task){
  const ids=new Set([t.id])
  // The generated implementation consumes both design documents, even though
  // design tasks are not executable dependencies in the development queue.
  if((r.executionMode||r.autoDeliver)&&t.kind==='设计')for(const item of r.tasks)if(item.kind!=='设计')ids.add(item.id)
  let size
  do {
    size=ids.size
    for(const x of r.tasks)if(x.deps.some(d=>ids.has(d)))ids.add(x.id)
  }while(ids.size!==size)
  return r.tasks.filter(x=>ids.has(x.id))
}
export function take(r:Request,t:Task){
  if(r.paused||waiting(r,t).length||t.talk.pending||t.draft)throw new LocalizedError('chat.tool.takeUnavailable')
  if(!t.files.length)throw new LocalizedError('chat.tool.openFileToEdit')
  checkLocalVersion(r,t)
  t.draft=t.files.map(f=>f.text)
  if(typeof t.view!=='number')t.view=0
}
export const changed=(t:Task)=>!!t.draft&&t.files.some((f,i)=>f.text!==t.draft![i])
function invalidateVersion(t:Task){
  t.rev++; delete t.talk.pending;delete t.result
  if(t.talk.queue?.some(q=>q.quality))t.talk.queue=t.talk.queue.filter(q=>!q.quality)
  delete t.review;delete t.test;delete t.accepted;delete t.manualAcceptance;delete t.evidence;delete t.reason
  t.phase=t.kind==='测试'?'审查':t.kind
  t.view=t.files.length?0:'diff'
}
export function checkInvalidation(r:Request,t:Task){
  const scope=affected(r,t)
  const locked=scope.find(x=>x!==t&&x.draft)
  if(locked)throw new LocalizedError('chat.tool.locked', {task:label(locked)})
  return scope
}
function reopenDelivery(r:Request){
  const flow=r.flow
  if(!flow||(!archived(flow)&&(!(r.autoDeliver||r.executionMode)||!flow.results.plan)))return
  if(flow.current!=='review'&&flow.current!=='archive'&&flow.current!==null)return
  flow.current=flow.definition.nodes.some(node=>node.id==='review')?'review':'archive'
  delete r.deliveryHeads
  delete r.reviewReport
  delete flow.reviewVerdict
  if(r.gitFlow)delete r.gitFlow.deliveryHeads
  for(const id of ['review','archive']){
    delete flow.results[id]
    const channel=flow.sessions[id]
    if(!channel)continue
    channel.deliveryScheduled=false
    if(channel.queue)channel.queue=channel.queue.filter(turn=>!turn.automatic||turn.resume)
  }
}
export function invalidate(r:Request,t:Task){
  const scope=checkInvalidation(r,t)
  if(scope.some(done))reopenDelivery(r)
  for(const task of scope)invalidateVersion(task)
}
export function localSources(r:Request,t:Task){
  return t.files.map(f=>r.documents?.find(d=>d.name===t.project&&d.root===t.copyFrom&&d.path===f.path)?.source??f)
}
function checkLocalVersion(r:Request,t:Task){
  if(!t.root&&localSources(r,t).some((f,i)=>f.text!==t.files[i].text))throw new LocalizedError('chat.tool.localVersion')
}
export function storeDocument(r:Request,doc:WorkspaceDocument){
  r.documents??=[]
  const index=r.documents.findIndex(d=>d.name===doc.name&&d.root===doc.root&&d.path===doc.path)
  if(index<0)r.documents.push(doc)
  else r.documents[index]=doc
}
export function discardDraft(t:Task){
  delete t.draft
  if(!t.files.some(f=>f.provisional))return
  const kept=t.files.filter(f=>!f.provisional)
  const active=typeof t.view==='number'?t.files[t.view]:undefined
  t.tabs=t.tabs.map(i=>kept.indexOf(t.files[i])).filter(i=>i>=0)
  t.files=kept
  if(active)t.view=kept.includes(active)?kept.indexOf(active):kept.length?0:'diff'
}
export function release(r:Request,t:Task,confirmed=false){
  if(!t.draft)throw new LocalizedError('chat.tool.editNotTaken')
  checkLocalVersion(r,t)
  if(!changed(t)){discardDraft(t);return}
  if(incomplete(t,t.draft))throw new LocalizedError('chat.tool.completePlanBeforeRelease')
  if(t.draft.some((s,i)=>s!==t.files[i].text&&!s.trim()))throw new LocalizedError('chat.tool.emptyEditedFile')
  if(done(t)&&!confirmed)throw new LocalizedError('chat.tool.confirmRevision')
  invalidate(r,t)
  t.files.forEach((f,i)=>{
    if(f.text===t.draft![i])return
    f.base=f.text
    f.text=t.draft![i]
    delete f.provisional
    if(!t.root)storeDocument(r,{name:t.project,root:t.copyFrom,path:f.path,source:{...f}})
  })
  discardDraft(t)
  t.phase='审查';t.view='diff'
}
export const needsProjectTests=(t:Task)=>!!t.root&&t.kind!=='设计'
export const passedRun=(t:Task)=>t.run?.rev===t.rev&&t.run.passed===true
export const hasAcceptanceEvidence=(t:Task)=>t.review===t.rev&&t.test===t.rev&&!!t.evidence?.trim()&&
  (!needsProjectTests(t)||passedRun(t))
export function checkAcceptanceEvidence(t:Task){
  if(!hasAcceptanceEvidence(t))throw new LocalizedError('chat.tool.reviewAndRetest')
}
export const canAcceptManually=(phase:Phase)=>phase==='审查'||phase==='测试'||phase==='验收'
function finishAcceptance(t:Task){
  t.accepted=t.rev;t.phase='已验收';t.view=0
}
export function acceptManually(r:Request,t:Task,decision:TaskDecision){
  if(decision.action!=='accept'||decision.rev!==t.rev||decision.phase!==t.phase||!canAcceptManually(t.phase))
    throw new LocalizedError('chat.tool.stageVersion')
  if(r.paused||t.talk.hold||!['可执行','待验收'].includes(state(r,t)))
    throw new LocalizedError('chat.tool.resolveBlockers')
  t.manualAcceptance={rev:t.rev,source:'user',at:new Date().toISOString()}
  finishAcceptance(t)
}
function passTest(t:Task,evidence:string){
  t.test=t.rev;t.evidence=evidence;t.phase='验收';t.view='test'
}
export function recordRun(r:Request,t:Task,run:TestRun){
  if(!needsProjectTests(t)||run.rev!==t.rev||t.review!==t.rev||t.phase!=='测试'||state(r,t)!=='可执行')throw new LocalizedError('chat.tool.rerunTests')
  t.run=run
  t.view='test'
  if(run.passed)passTest(t,testEvidence(run))
}
export function advance(r:Request,t:Task,evidence=''){
  checkLocalVersion(r,t)
  if(r.paused||!['可执行','待验收'].includes(state(r,t)))throw new LocalizedError('chat.tool.resolveBlockers')
  switch(t.phase){
    case '设计':case '开发':
      if(!t.files.length&&!t.changes?.length&&!t.result)throw new LocalizedError('chat.tool.finishChanges')
      if(incomplete(t))throw new LocalizedError('chat.tool.completePlan')
      if(t.files.some(f=>!f.text.trim()))throw new LocalizedError('chat.tool.fillFiles')
      t.phase='审查';t.view='diff';delete t.reason;break
    case '审查':
      t.review=t.rev;t.phase='测试';t.view='test';break
    case '测试':
      if(needsProjectTests(t))throw new LocalizedError('chat.tool.requiresTestRunner')
      if(t.review!==t.rev||!evidence.trim()||/^(?:ok|pass(?:ed)?|通过|是|成功|测试通过|验证通过)[。.!！]*$/i.test(evidence.trim()))throw new LocalizedError('chat.tool.specificTestEvidence')
      passTest(t,evidence.trim());break
    case '验收':
      checkAcceptanceEvidence(t)
      finishAcceptance(t);break
    default:throw new LocalizedError('chat.tool.alreadyAccepted')
  }
}
export function reject(r:Request,t:Task,reason:string){
  if(!reason.trim()||r.paused||t.draft||waiting(r,t).length||!['审查','测试','验收'].includes(t.phase))throw new LocalizedError('chat.tool.rejectionUnavailable')
  invalidate(r,t)
  t.phase='开发';t.reason=reason
}
export function openTask(w:Workspace,index:number,t:Task,view?:Task['view']){
  const r=w.requests[index]
  delete r.activeNode
  w.active=index;w.chat=-1;r.selected=t.id;r.folded=false
  r.collapsed=r.collapsed.filter(k=>k!==t.project)
  revealPlanTask(r,t)
  if(view!==undefined){
    t.view=view
    if(typeof view==='number'&&!t.tabs.includes(view))t.tabs.push(view)
  }
}
