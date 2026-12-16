import {archiveHint,archiveNotes,knowledgeProjects} from './archiveKnowledge.ts'
import {reviewCycle,ReviewDecisionError} from './reviewPolicy.ts'
import {requestScope} from './directories.ts'
import {reviewContext} from './automation.ts'
import {createFlow,nodeReached,nodeTitle,planningStep,upgradePlanningDefinition,type FlowNode} from './flowDefinition.ts'
import {createI18n,LocalizedError} from '../i18n/messages.ts'
import {deliverableTools,reviewRepairTool} from './flowDeliverables.ts'
import {planFiles,requestHandoffPath,requestPlanFile,requestPlanPath,requestPlanReferences,requestReviewReportPath,savedPlan,submittedPlan} from './planFiles.ts'
import {selectNodeDocument} from './sessionEditor.ts'
import {planChildrenByParent} from './planTree.ts'
import {scheduleDevelopment} from './developmentQueue.ts'
import {canOpenFlowNode,done,get,manualAcceptance,nextTaskId,state,taskReasonText,thread,uniqueRequirementTitle,type ChatProject,type Request,type Task,type Workspace} from './workflow.ts'

type Args=Record<string,unknown>
export type FlowTool={
  name:string, description:string, parameters:Args
  query?:boolean
  run:(request:Request,args:Args,node:FlowNode,translate:ReturnType<typeof createI18n>['t'])=>string
}
export type ToolCall={id?:string,name:string,arguments:Args}

// The desktop CLIs transport assistant messages as text.
export const toolProtocol='普通回复和提问直接用文字。调用工具时，单独返回标准 assistant 消息 JSON，如 '+JSON.stringify({
  role:'assistant',content:null,tool_calls:[{id:'call_1',type:'function',function:{name:'工具名',arguments:{}}}]
})+'。每次调用使用唯一 id，直接把参数对象填入 arguments，不要再编码成字符串。工具结果通过 role=tool 和对应的 tool_call_id 返回。'

export function toolRequest(tools:unknown[],input:string,history:unknown[]=[]){
  return {tools:tools.map(fn=>({type:'function',function:fn})),messages:[{role:'user',content:input},...history]}
}

// The provider already has the turn's instructions and original user message.
export function toolContinuation(messages:unknown[]){
  return '这是本轮上一次调用后的增量消息。请继续处理本轮请求，不要重复已执行的工具调用。\n'+
    JSON.stringify({messages})
}

export function toolResponse(content:string,calls:ToolCall[],results:string[]){
  const tool_calls=calls.map(call=>({type:'function',id:call.id||crypto.randomUUID(),
    function:{name:call.name,arguments:JSON.stringify(call.arguments)}}))
  return [{role:'assistant',content:content||null,tool_calls},
    ...tool_calls.map(({id},i)=>({role:'tool',tool_call_id:id,content:results[i]}))]
}
export const flowOf=(r:Request)=>r.flow??=createFlow()

export function nodeProjectGuidance(_node:string,projects:readonly ChatProject[]){
  const bound=projects.filter(project=>project.root)
  if(!bound.length)return ''
  return '关联项目（主项目在前）：'+JSON.stringify(bound)+'\n'
}

export function selectNode(w:Workspace,r:Request,id:string){
  const flow=flowOf(r)
  const node=flow.definition.nodes.find(n=>n.id===id)
  if(!node)throw Error('找不到流程节点')
  if(!nodeReached(flow,id))throw Error('尚未到达该流程节点')
  if(!canOpenFlowNode(r,id))throw new LocalizedError('chat.flow.tasksNotAccepted')
  selectNodeDocument(r,node)
  w.active=w.requests.indexOf(r)
  w.chat=-1
  w.panel='需求与任务'
  r.folded=false
  r.activeNode=id
  return flow.sessions[id]??={...thread(r.talk.agent),model:r.talk.model}
}

type PlanEntry={id:number,children:PlanEntry[]}

function planEntries(r:Request):PlanEntry[]{
  const groups=planChildrenByParent(r)
  function children(parentId?:number):PlanEntry[]{
    return (groups.get(parentId)??[]).map(task=>({id:task.id,children:children(task.id)}))
  }
  return children()
}

function acceptanceSummary(task:Task){
  const receipt=manualAcceptance(task)
  return receipt&&{source:receipt.source,rev:receipt.rev,at:receipt.at}
}

function snapshot(r:Request){
  const {definition,current,results,reviewRepairs,reviewVerdict}=flowOf(r)
  const brief=r.brief?.replace(/^(https?:\/\/[^?#\s]+)[?#].*$/i,'$1')
  return {
    definition:upgradePlanningDefinition(definition),current,results,reviewRepairs:reviewRepairs&&{summary:reviewRepairs.summary,taskIds:reviewRepairs.taskIds},reviewVerdict,paused:r.paused,autoDeliver:r.autoDeliver,
    requirement:{title:r.title,brief,executionMode:r.executionMode,projects:requestScope(r),gitFlow:r.gitFlow,plans:requestPlanReferences(r),reviewReport:requestReviewReportPath(r)?.path},
    plan:{tasks:planEntries(r),nextTaskId:nextTaskId(r)},
    tasks:r.tasks.map(t=>({
      id:t.id,name:t.name,project:t.project,kind:t.kind,group:t.group,parentId:t.parentId,deps:t.deps,phase:t.phase,status:state(r,t),
      rev:t.rev,review:t.review,test:t.test,accepted:t.accepted,manualAcceptance:acceptanceSummary(t),
      evidence:t.evidence,
      description:t.description,acceptanceCriteria:t.acceptanceCriteria,goTests:t.goTests,
      ...(r.autoDeliver&&t.kind!=='设计'?{
        result:t.result?.slice(-1500),changes:t.changes?.map(f=>({path:f.path,status:f.status,commit:f.commit})),
        verification:t.qualityLog?.filter(entry=>entry.rev===t.rev).map(entry=>({...entry,summary:entry.summary.slice(-1200)}))
      }:{}),
      files:t.files.map(f=>({path:artifactPath(r,t,f.path),text:t.kind==='设计'?f.text:undefined}))
    }))
  }
}

function taskRounds(task:Task){
  const turns=[]
  let input:number|undefined
  const messages=task.talk.messages
  for(const [index,message] of messages.entries()){
    if(message.from==='我')input=!message.trace||message.trace.outcome==='done'?index:undefined
    else if(input!==undefined&&message.from!=='系统'){
      const question=messages[input]
      turns.push({index:input,input:question.text,stage:question.quality,agent:message.from,result:message.text})
      input=undefined
    }
  }
  return turns.length?turns:undefined
}

export function handoffWorkflow(r:Request){
  const workflow=snapshot(r)
  // Older requests may use the complete Markdown as the node result.
  // Keep one copy on disk and resolve these references when opening a turn.
  const results={...workflow.results}
  const resultFiles:Record<string,string>={}
  for(const {document,path} of workflow.requirement.plans??[]){
    if(submittedPlan(r,document)&&results[document]&&results[document]===requestPlanFile(r,document)?.source.text){
      resultFiles[document]=path
      delete results[document]
    }else if((results[document]?.length??0)>4000){
      // After revision the previous full document is history, not the active plan.
      results[document]=results[document]!.slice(0,1200)+'…（历史摘要，当前方案见 '+path+'）'
    }
  }
  const {gitFlow}=r
  workflow.requirement.gitFlow=gitFlow&&{
    id:gitFlow.id,mode:gitFlow.mode,workspaces:gitFlow.workspaces,merge:gitFlow.merge,
  }
  const diffBudget=Math.floor(24000/Math.max(1,r.tasks.filter(t=>t.kind!=='设计').length))
  return {
    ...workflow,results,resultFiles,
    contracts:r.contracts??[],
    tasks:workflow.tasks.map((entry,i)=>{
      const task=r.tasks[i]
      const {checks,planningEvents,run,reason}=task
      return {...entry,files:task.files.map(f=>({
        ...f,path:artifactPath(r,task,f.path),
        text:task.kind==='设计'?undefined:f.text.slice(0,1500),
        base:task.kind==='设计'&&f.base===f.text?undefined:f.base?.slice(0,1500),
      })),checks,planningEvents,run:run?.rev===task.rev?{...run,output:run.output.slice(-2800)}:undefined,
        reason:taskReasonText(reason)?.slice(-8000),result:task.result?.slice(-3000),rounds:taskRounds(task),
        changes:task.changes?.map(({root,path,status,head,commit})=>({root,path,status,head,commit})),
        verification:task.qualityLog?.filter(line=>line.rev===task.rev).map(line=>({...line,summary:line.summary.slice(-2800)})),
        reviewContext:task.kind==='设计'?undefined:reviewContext({
          ...task,changes:task.changes?.map(change=>({...change,commit:undefined}))
        },diffBudget)}
    })
  }
}

export type HandoffWorkflow=ReturnType<typeof handoffWorkflow>

function handoffOverview({tasks,contracts:_,results,resultFiles,...workflow}:HandoffWorkflow){
  // Legacy handoffs may resolve a result alias back to the entire Markdown.
  const decisions={...results}
  for(const node of Object.keys(resultFiles))delete decisions[node]
  return {...workflow,results:decisions,resultFiles,
    tasks:tasks.map(({id,name,project,kind,group,parentId,deps,phase,status,rev,files})=>({
      id,name,project,kind,group,parentId,deps,phase,status,rev,files:files.map(({path})=>({path}))
    }))
  }
}

function artifactPath(r:Request,t:Task,path:string){
  return (t.kind==='设计'?requestPlanPath(r,path)?.path:undefined)??path
}

const readTools:FlowTool[]=[
  {name:'get_workflow',query:true,description:'获取工作流定义、当前节点、节点成果、需求内容、方案、开发计划任务树和任务状态。',
    parameters:{type:'object',properties:{}},run:r=>JSON.stringify(snapshot(r))},
  {name:'read_task',query:true,description:'按任务编号读取交付范围、验收条件、文件内容与基线、变更路径、项目测试运行记录及当前版本的验证结论。',
    parameters:{type:'object',properties:{id:{type:'integer'}},required:['id']},
    run:(r,args)=>{
      if(typeof args.id!=='number')throw new LocalizedError('chat.flow.taskId')
      const task=get(r,args.id)
      const {rev,files,checks,planningEvents,run,reason,description,acceptanceCriteria}=task
      return JSON.stringify({rev,description,acceptanceCriteria,manualAcceptance:acceptanceSummary(task),
        files:files.map(f=>({...f,path:artifactPath(r,task,f.path)})),checks,planningEvents,run,reason:taskReasonText(reason),
        changes:task.changes?.map(({root,path,status,head,commit})=>({root,path,status,head,commit})),
        verification:task.qualityLog?.filter(entry=>entry.rev===task.rev)})
    }}
]

function advanceTool(legacyDelivery:boolean,review=false,projects:string[]=[]):FlowTool{
  const properties={summary:{type:'string',minLength:1,description:'简述本节点确定的关键决定和下游约束。不复制方案、任务清单或执行过程。'},
    ...(projects.length?{knowledge:{type:'array',description:'按项目保存可复用的新增知识；无新增时省略。',items:{
      type:'object',required:['project','markdown'],properties:{project:{type:'string',enum:projects},markdown:{type:'string',minLength:1}}
    }}}:{}),
    ...(review?{verdict:{type:'string',enum:['pass','pass_with_notes'],description:'通过，或通过但有非阻断问题。阻断问题使用 request_review_repairs。'}}:{}),
    ...(legacyDelivery?{deliver:{type:'boolean',description:'用户明确委托交付时设为 true，要求只做方案或取消委托时设为 false。未提及时省略并沿用此前委托。提交计划后才按依赖安排开发。'}}:{})}
  return {
    name:'advance_node',description:'提交当前节点成果并交接。设计节点需保存完整方案，开发计划节点需有开发任务。放在本批调用的最后。',
    parameters:{type:'object',properties,required:['summary']},
    run:(r,{summary,deliver,verdict,knowledge},node,translate)=>{
      if(knowledge!==undefined&&!projects.length)throw new LocalizedError('chat.flow.invalidCalls')
      const notes=archiveNotes(r,knowledge)
      const flow=flowOf(r)
      const step=planningStep(flow.definition,node.id)
      if(step&&'document' in step&&!savedPlan(r,step.document)){
        if(!requestPlanFile(r,step.document))throw new LocalizedError('chat.flow.missingPlan',{path:planFiles[step.document]})
        throw new LocalizedError('chat.flow.incompletePlan')
      }
      if(step&&'developmentTasks' in step&&!r.tasks.some(task=>task.kind==='开发'))
        throw new LocalizedError('chat.flow.createTasksFirst')
      if(deliver!==undefined&&(!(r.executionMode===undefined?legacyDelivery:step)||typeof deliver!=='boolean'))
        throw new LocalizedError('chat.flow.invalidCalls')
      if(r.executionMode===undefined&&typeof deliver==='boolean'){
        if(deliver&&!r.primaryRoot)throw new LocalizedError('chat.tool.noDeliveryProject')
        r.autoDeliver=deliver
      }
      const autoDeliver=r.executionMode?r.executionMode==='auto':r.autoDeliver
      if(node.id==='plan'&&r.executionMode==='auto'&&!r.primaryRoot)throw new LocalizedError('chat.tool.noDeliveryProject')
      if((r.executionMode||autoDeliver||node.id==='review'&&flow.reviewRepairs)&&['plan','review','archive'].includes(node.id)){
        const tasks=r.tasks.filter(t=>t.kind!=='设计')
        if(!tasks.length)throw new LocalizedError('chat.flow.createTasksFirst')
        if(node.id!=='plan'&&!tasks.every(done))throw new LocalizedError('chat.flow.tasksNotAccepted')
      }
      const index=flow.definition.nodes.findIndex(candidate=>candidate.id===node.id)
      const next=flow.definition.nodes[index+1]
      flow.results[node.id]=String(summary).trim()
      flow.current=next?.id??null
      if(node.id==='review'){
        if(verdict!==undefined&&verdict!=='pass'&&verdict!=='pass_with_notes')
          throw new ReviewDecisionError('chat.flow.reviewVerdict')
        flow.reviewVerdict=verdict??'pass'
        delete flow.reviewRepairs
      }
      const advanced=next?translate('chat.flow.advanced',{name:nodeTitle(flow.definition,next,translate)}):translate('chat.flow.completed')
      const count=node.id==='plan'&&autoDeliver&&r.primaryRoot?scheduleDevelopment(r):0
      if(notes.length)return [advanced,...notes.map(n=>n.root+'/'+n.path)].join('\n')
      return count?advanced+'\n'+translate('chat.tool.scheduled',{count}):advanced
    }
  }
}

const nameRequirement={
  name:'name_requirement',
  description:'理解需求正文后，用一句简短、具体的标题概括要完成的变更。仅替换临时名称，不改需求正文。',
  parameters:{type:'object',properties:{title:{type:'string',minLength:1,maxLength:48}},required:['title']}
}

export const flowToolNames:readonly string[]=Object.freeze(
  [...readTools,advanceTool(false),...deliverableTools,reviewRepairTool,nameRequirement].map(({name})=>name)
)

const object=(value:unknown):value is Args=>!!value&&typeof value==='object'&&!Array.isArray(value)
const flowReplyBody=(reply:string)=>reply.trim().replace(/^\x60{3}(?:json)?\s*/i,'').replace(/\s*\x60{3}$/,'')
const flowEnvelope=(value:unknown):value is Args=>
  object(value)&&('tool_calls' in value||value.role==='assistant'||'calls' in value||'message' in value)
const toolReceipt=(value:unknown)=>object(value)&&(value.role==='tool'||'tool_call_id' in value)
const flowMessage=(value:Args)=>{
  const content=value.content??value.message
  return typeof content==='string'?content.trim():''
}
const flowFields=['"role"','"content"','"tool_calls"','"tool_call_id"','"message"','"calls"']

// Live events contain cumulative snapshots. Hold an ambiguous JSON prefix until
// it can be shown as Markdown or decoded as an assistant message.
export function visibleFlowText(text:string,complete=false):string|undefined{
  const trimmed=text.trim()
  if(!trimmed)return undefined
  if(!complete&&['```','```json'].some(fence=>fence.startsWith(trimmed.toLowerCase())))return undefined
  const fenced=trimmed.match(/^\x60{3}(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n\x60{3}(?=\s|$)/i)
  const body=fenced?.[1].trim()??flowReplyBody(text)
  if(!/^\{\s*(?:"|$)/.test(body))return text
  try{
    const value:unknown=JSON.parse(body)
    if(toolReceipt(value))return undefined
    if(!flowEnvelope(value))return text
    return (!fenced||fenced[0]===trimmed?flowMessage(value):'')||undefined
  }catch{
    const firstField=body.slice(1).trimStart()
    if(!complete||firstField&&flowFields.some(field=>firstField.startsWith(field)||field.startsWith(firstField)))
      return undefined
    return text
  }
}

export class InvalidToolCallsError extends LocalizedError {
  readonly tool?:string
  constructor(tool?:string){
    super('chat.flow.invalidCalls')
    this.tool=tool
  }
}
// A provider can close arguments and function but omit the outer call brace.
// Only recover that final delimiter; never complete a value or a truncated batch.
function parseEnvelope(body:string):unknown{
  try{return JSON.parse(body)}
  catch(error){
    if(!/}\s*}\s*]\s*}$/.test(body))throw error
    const repaired=JSON.parse(body.replace(/]\s*}$/, '}]}'))
    const last=Array.isArray(repaired?.tool_calls)&&repaired.tool_calls.at(-1)
    if(repaired?.role!=='assistant'||last?.type!=='function'||!object(last.function?.arguments))throw error
    return repaired
  }
}
export function parseFlowReply(reply:string,validateWithTool?:string):{message:string,calls:ToolCall[]}{
  let value:unknown
  try{value=parseEnvelope(flowReplyBody(reply))}
  catch{
    if(visibleFlowText(reply,true)===undefined&&reply.trim())throw new InvalidToolCallsError()
    return {message:reply,calls:[]}
  }
  if(toolReceipt(value))throw new InvalidToolCallsError()
  if(!flowEnvelope(value))return {message:reply,calls:[]}
  // Existing CLI sessions may still answer in the earlier message/calls format.
  const rawCalls=Array.isArray(value.tool_calls)?value.tool_calls.map(call=>{
    if(!object(call)||!object(call.function))throw new InvalidToolCallsError()
    const {name,arguments:args}=call.function
    try{return {id:call.id,name,arguments:typeof args==='string'?JSON.parse(args):args}}
    catch{throw new InvalidToolCallsError(typeof name==='string'?name:undefined)}
  }):value.tool_calls??value.calls??[]
  // This tool already rejects empty arguments as a recoverable tool failure.
  const calls=validateWithTool&&Array.isArray(rawCalls)?rawCalls.map(call=>
    object(call)&&call.name===validateWithTool&&!object(call.arguments)?{name:call.name,arguments:{}}:call
  ):rawCalls
  if(!Array.isArray(calls)||!calls.every(c=>object(c)&&typeof c.name==='string'&&object(c.arguments))){
    // Preserve the recognized tool's identity without exposing any call for execution.
    const tool=validateWithTool&&Array.isArray(calls)&&calls.some(call=>object(call)&&call.name===validateWithTool)
      ?validateWithTool:undefined
    throw new InvalidToolCallsError(tool)
  }
  const message=flowMessage(value)
  if(!message&&!calls.length)throw new LocalizedError('chat.flow.emptyReply')
  return {message,calls}
}

// One capability binding per invocation. The UI may have switched to another session by reply time.
export function nodeCapability(r:Request,selectedNode:string,extensions:FlowTool[]=deliverableTools,
  handoff?:{workflow:HandoffWorkflow,path:string},requests:readonly Request[]=[]){
  const flow=flowOf(r)
  const channel=flow.sessions[selectedNode]
  const checkpoint=channel?.active
  const projectRoot=requestHandoffPath(r)?.root
  const workflow=snapshot(r)
  const selected=workflow.definition.nodes.find(n=>n.id===selectedNode)
  if(!selected)throw new LocalizedError('chat.flow.missingNode')
  const node:FlowNode=selected
  const step=planningStep(workflow.definition,selectedNode)
  const document=step&&'document' in step?step.document:undefined
  const original=document&&requestPlanFile(r,document)?.source.text
  const upstreamPlans=step?.upstream.flatMap(document=>{
    const plan=savedPlan(r,document)
    if(!plan)return []
    const {text,...reference}=plan
    const taskId=requestPlanFile(r,document)!.task.id
    return [{...reference,taskId,...(handoff?{}:{text})}]
  })
  const projects=node.id==='archive'?knowledgeProjects(r).map(p=>p.name):[]
  const advance=advanceTool(!!step&&!!r.primaryRoot&&r.executionMode===undefined,node.id==='review',projects)
  const naming:FlowTool={...nameRequirement,run:(target,{title})=>{
    if(!target.autoTitlePending)return target.title
    if(typeof title!=='string'||!title.trim())throw new LocalizedError('chat.flow.requirementTitle')
    target.title=uniqueRequirementTitle(requests,title,r)
    delete target.autoTitlePending
    return target.title
  }}
  const tools=[...readTools,...extensions.filter(tool=>node.tools?.includes(tool.name)),
    ...(document==='product'?[naming]:[]),
    ...(node.id==='review'&&r.primaryRoot&&workflow.current==='review'?[reviewRepairTool]:[]),advance]
  const descriptors=tools.map(({name,description,parameters})=>({name,description,parameters}))
  const initial=JSON.stringify(workflow)
  const promptWorkflow=handoff&&handoffOverview(handoff.workflow)
  // Detailed handoff information is available on request, without repeating chat history.
  const workflowDetails=handoff&&{
    ...handoff.workflow,
    tasks:handoff.workflow.tasks.map(({rounds:_,...task})=>task)
  }
  function checkCurrent(){
    if(r.paused)throw new LocalizedError('chat.flow.paused')
    if(requestHandoffPath(r)?.root!==projectRoot||r.flow!==flow||
      flow.sessions[selectedNode]!==channel||channel?.active!==checkpoint||
      flow.current!==workflow.current||document&&requestPlanFile(r,document)?.source.text!==original)
      throw new LocalizedError('chat.flow.changed')
  }
  function runBatch(target:Request,calls:ToolCall[],translate:ReturnType<typeof createI18n>['t'],
    onFailure?:(call:ToolCall)=>void){
    let modified=false
    return calls.map((call,i)=>{
      const {name,arguments:args}=call
      try{
        const tool=tools.find(tool=>tool.name===name)
        if(!tool)throw new LocalizedError('chat.flow.missingTool',{name})
        const query=!!tool.query
        if(!query&&flowOf(target).current!==selectedNode)throw new LocalizedError('chat.flow.currentOnly')
        if(tool===reviewRepairTool&&i!==calls.length-1)throw new LocalizedError('chat.flow.reviewRepairLast')
        if(tool===advance){
          if(i!==calls.length-1)throw new LocalizedError('chat.flow.advanceLast')
          if(typeof args.summary!=='string'||!args.summary.trim())throw new LocalizedError('chat.flow.summary')
        }
        // The disk snapshot predates this batch. Reads after a write use the staged state.
        if(!modified&&handoff&&tool===readTools[0])
          return {tool,query,result:JSON.stringify(workflowDetails)}
        if(!modified&&handoff&&tool===readTools[1]){
          if(typeof args.id!=='number')throw new LocalizedError('chat.flow.taskId')
          const task=handoff.workflow.tasks.find(t=>t.id===args.id)
          if(!task)throw new LocalizedError('chat.flow.missingTask',{id:String(args.id)})
          if(get(target,args.id).rev!==task.rev)throw new LocalizedError('chat.flow.staleTask')
        }
        const result=tool.run(target,args,node,translate)
        if(!query)modified=true
        return {tool,query,result}
      }catch(error){
        onFailure?.(call)
        throw error
      }
    })
  }
  return {
    snapshot:initial,
    preview(calls:ToolCall[]):Request{
      checkCurrent()
      const preview=structuredClone(r)
      runBatch(preview,calls,createI18n(undefined).t)
      return preview
    },
    prompt(input:string,outputs:unknown[]=[],conversation?:{instructions:string,state:unknown,tools:unknown[],context?:string},delta=false){
      if(delta)return toolContinuation(outputs)
      const {tools:toolSchemas,messages}=toolRequest([...descriptors,...conversation?.tools??[]],input,outputs)
      return [
        '按本轮用户消息和 selectedNode 的 instruction 工作；节点状态以 workflow.current 为准。',
        toolProtocol,
        document==='product'&&r.autoTitlePending&&'读懂需求正文后立即调用 name_requirement，用与需求一致的语言概括核心改动；链接需求先读取正文，不用网址或页面编号作标题。然后继续产品方案设计。',
        projects.length&&archiveHint,
        ...(step&&r.executionMode==='auto'?[
          '新建时已选择自动推进。请正常完成并提交本节点成果；无需额外请求交付授权，已关联项目时 Ply 会在计划提交后按依赖安排开发。'
        ]:step&&r.executionMode==='manual'?[
          '新建时已选择手动推进。请正常完成并提交本节点成果；提交只解锁下一步，不会自动启动。'
        ]:step&&r.primaryRoot?[
          '明确委托自动交付时，可在 advance_node 设置 deliver:true；只记录委托或取消用 set_request_delivery。'
        ]:[]),
        ...(conversation?[conversation.instructions]:[]),
        JSON.stringify({selectedNode,reviewContext:node.id==='review'?reviewCycle(flow):undefined,upstreamPlans,tools:toolSchemas,workflowPath:handoff?.path,workflow:promptWorkflow??workflow,
          trigger:'chat',automatic:checkpoint?.turn.automatic||undefined,context:conversation?.context,conversation:conversation?.state,messages})
      ].filter(Boolean).join('\n')
    },
    execute(calls:ToolCall[],receipt?:(text:string)=>void,onAction?:(call:ToolCall,status:'done'|'failed')=>void,
      translate=createI18n(undefined).t){
      checkCurrent()
      if(!calls.length)return []
      const operations=runBatch(structuredClone(r),calls,translate,call=>onAction?.(call,'failed'))
      // Replay validated domain mutations synchronously to preserve live task and thread identities.
      operations.forEach(({tool,query},i)=>{
        if(!query)tool.run(r,calls[i].arguments,node,translate)
      })
      return operations.map(({tool,query,result},i)=>{
        onAction?.(calls[i],'done')
        if(!query)receipt?.(result)
        return {name:tool.name,query,result}
      })
    }
  }
}
