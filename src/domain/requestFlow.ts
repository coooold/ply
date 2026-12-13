import {requestScope} from './directories.ts'
import {reviewContext} from './automation.ts'
import {createFlow,nodeReached,upgradePlanningDefinition,type FlowNode} from './flowDefinition.ts'
import {deliverableTools} from './flowDeliverables.ts'
import {requestPlanFile,requestPlanPath,requestPlanReferences} from './planFiles.ts'
import {selectNodeDocument} from './sessionEditor.ts'
import {planChildrenByParent} from './planTree.ts'
import {done,get,nextTaskId,state,thread,type Request,type Task,type Workspace} from './workflow.ts'

type Args=Record<string,unknown>
export type FlowTool={
  name:string, description:string, parameters:Args
  query?:boolean
  run:(request:Request,args:Args,node:FlowNode)=>string
}
export type ToolCall={name:string,arguments:Args}
export const flowOf=(r:Request)=>r.flow??=createFlow()

export function selectNode(w:Workspace,r:Request,id:string){
  const flow=flowOf(r)
  const node=flow.definition.nodes.find(n=>n.id===id)
  if(!node)throw Error('找不到流程节点')
  if(!nodeReached(flow,id))throw Error('尚未到达该流程节点')
  if(node.document)selectNodeDocument(r,node.document)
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

function snapshot(r:Request){
  const {definition,current,results}=flowOf(r)
  const brief=r.brief?.replace(/^(https?:\/\/[^?#\s]+)[?#].*$/i,'$1')
  return {
    definition:upgradePlanningDefinition(definition),current,results,paused:r.paused,
    requirement:{title:r.title,brief,projects:requestScope(r),gitFlow:r.gitFlow,plans:requestPlanReferences(r)},
    plan:{tasks:planEntries(r),nextTaskId:nextTaskId(r)},
    tasks:r.tasks.map(t=>({
      id:t.id,name:t.name,project:t.project,kind:t.kind,parentId:t.parentId,deps:t.deps,phase:t.phase,status:state(r,t),
      rev:t.rev,review:t.review,test:t.test,accepted:t.accepted,evidence:t.evidence,
      description:t.description,acceptanceCriteria:t.acceptanceCriteria,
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
    if(message.from==='我')input=index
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
  // Automatic planning uses the complete Markdown as the node result.
  // Keep one copy on disk and resolve these references when opening a turn.
  const results={...workflow.results}
  const resultFiles:Record<string,string>={}
  for(const {document,path} of workflow.requirement.plans??[]){
    if(results[document] && results[document]===requestPlanFile(r,document)?.source.text){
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
        reason:reason?.slice(-8000),result:task.result?.slice(-3000),rounds:taskRounds(task),
        changes:task.changes?.map(({root,path,status,commit})=>({root,path,status,commit})),
        verification:task.qualityLog?.filter(line=>line.rev===task.rev).map(line=>({...line,summary:line.summary.slice(-2800)})),
        reviewContext:task.kind==='设计'?undefined:reviewContext({
          ...task,changes:task.changes?.map(change=>({...change,commit:undefined}))
        },diffBudget)}
    })
  }
}

export type HandoffWorkflow=ReturnType<typeof handoffWorkflow>

function artifactPath(r:Request,t:Task,path:string){
  return (t.kind==='设计'?requestPlanPath(r,path)?.path:undefined)??path
}

const readTools:FlowTool[]=[
  {name:'get_workflow',query:true,description:'获取工作流定义、当前节点、节点成果、需求内容、方案、开发计划任务树和任务状态。',
    parameters:{type:'object',properties:{}},run:r=>JSON.stringify(snapshot(r))},
  {name:'read_task',query:true,description:'按任务编号读取交付范围、验收条件、文件内容与基线、变更路径、项目测试运行记录及当前版本的验证结论。',
    parameters:{type:'object',properties:{id:{type:'integer'}},required:['id']},
    run:(r,args)=>{
      if(typeof args.id!=='number')throw Error('请提供任务编号')
      const task=get(r,args.id)
      const {rev,files,checks,planningEvents,run,reason,description,acceptanceCriteria}=task
      return JSON.stringify({rev,description,acceptanceCriteria,
        files:files.map(f=>({...f,path:artifactPath(r,task,f.path)})),checks,planningEvents,run,reason,
        changes:task.changes?.map(({root,path,status,commit})=>({root,path,status,commit})),
        verification:task.qualityLog?.filter(entry=>entry.rev===task.rev)})
    }}
]

function advanceTool():FlowTool{
  return {
    name:'advance_node',description:'完成本会话对应的当前节点，将成果交给下一节点。末节点完成时结束流程。放在最后一次调用。',
    parameters:{type:'object',properties:{summary:{type:'string',minLength:1}},required:['summary']},
    run:(r,{summary},node)=>{
      const flow=flowOf(r)
      if(r.autoDeliver&&['plan','review','archive'].includes(node.id)){
        const tasks=r.tasks.filter(t=>t.kind!=='设计')
        if(!tasks.length)throw Error('请先用 create_tasks 创建可执行的开发任务。')
        if(node.id!=='plan'&&!tasks.every(done))throw Error('仍有任务未通过当前版本验收。')
      }
      const index=flow.definition.nodes.findIndex(candidate=>candidate.id===node.id)
      const next=flow.definition.nodes[index+1]
      flow.results[node.id]=String(summary).trim()
      flow.current=next?.id??null
      return next?'已进入「'+next.title+'」':'需求流程已完成'
    }
  }
}

const object=(value:unknown):value is Args=>!!value&&typeof value==='object'&&!Array.isArray(value)
export function parseFlowReply(reply:string):{message:string,calls:ToolCall[]}{
  let value:unknown
  try{value=JSON.parse(reply.trim().replace(/^\x60{3}(?:json)?\s*/i,'').replace(/\s*\x60{3}$/,''))}
  catch{return {message:reply,calls:[]}}
  if(!object(value)||!('calls' in value||'message' in value))return {message:reply,calls:[]}
  const calls=value.calls??[]
  if(!Array.isArray(calls)||!calls.every(c=>object(c)&&typeof c.name==='string'&&object(c.arguments)))
    throw Error('Agent 返回的工具调用格式无效')
  const message=typeof value.message==='string'?value.message.trim():''
  if(!message&&!calls.length)throw Error('Agent 未返回节点结果')
  return {message,calls}
}

// One capability binding per invocation. The UI may have switched to another session by reply time.
export function nodeCapability(r:Request,selectedNode:string,extensions:FlowTool[]=deliverableTools,
  handoff?:{workflow:HandoffWorkflow,path:string}){
  const flow=flowOf(r)
  const workflow=snapshot(r)
  const node=workflow.definition.nodes.find(n=>n.id===selectedNode)
  if(!node)throw Error('找不到流程节点')
  const advance=advanceTool()
  const tools=[...readTools,...extensions.filter(tool=>node.tools?.includes(tool.name)),advance]
  const descriptors=tools.map(({name,description,parameters})=>({name,description,parameters}))
  const initial=JSON.stringify(workflow)
  function checkCurrent(){
    if(r.paused)throw Error('需求已暂停')
    if(initial!==JSON.stringify(snapshot(r)))throw Error('需求内容或流程已更新，请基于最新内容重试')
  }
  return {
    snapshot:initial,
    preview(calls:ToolCall[]):Request{
      checkCurrent()
      const preview=structuredClone(r)
      nodeCapability(preview,selectedNode,extensions).execute(calls)
      return preview
    },
    prompt(input:string,outputs:unknown[]=[]){
      return [
        '你正在 Ply2 需求节点会话中工作。按 selectedNode 的 instruction 执行，结合用户本轮要求和已有成果。',
        '用以下 JSON 协议调用 Ply2 工具。仅返回一个 JSON 对象，格式 {"message":"给用户的简体中文回复","calls":[{"name":"工具名","arguments":{}}]}。',
        '查询工具返回的数据会通过 outputs 交给你继续处理。写入和推进可在同一回复中依次调用。完成当前节点时最后调用 advance_node，summary 记录成果和交接信息。',
        ...(workflow.requirement.plans?['workflow.requirement.plans 列出方案在主项目中的相对路径。']:[]),
        ...(tools.some(tool=>tool.name==='create_tasks')?[
          'workflow.plan.tasks 按显示顺序列出开发任务树，编号对应 workflow.tasks 中的任务。workflow.plan.nextTaskId 是下一新任务的编号。',
          '新建开发任务时，通过 description 和 acceptanceCriteria 把范围、交付物和可验证结果交给后续开发与审查会话。先核对已有任务及其交付范围。',
          '例如 {"description":"在订单列表中增加按状态筛选。","acceptanceCriteria":["选择已支付后，列表仅显示已支付的订单。"]}。'
        ]:[]),
        '有疑问或阻塞时回复具体问题，calls 为空数组。若所选节点不是当前节点，结合现状答疑或梳理准备工作，流程按定义顺序推进。',
        JSON.stringify({workflow:handoff?.workflow??JSON.parse(initial),workflowPath:handoff?.path,selectedNode,tools:descriptors,outputs,input})
      ].join('\n')
    },
    execute(calls:ToolCall[],receipt?:(text:string)=>void,onAction?:(call:ToolCall,status:'done'|'failed')=>void){
      checkCurrent()
      const operations=calls.map((call,i)=>{
        const tool=tools.find(t=>t.name===call.name)
        if(!tool)throw Error('当前节点没有工具 '+call.name)
        const query=!!tool.query
        if(!query&&flow.current!==selectedNode)throw Error('只能推进当前流程节点')
        if(tool===advance){
          if(i!==calls.length-1)throw Error('推进节点应为最后一次调用')
          const {summary}=call.arguments
          if(typeof summary!=='string'||!summary.trim())throw Error('请提供节点成果摘要')
        }
        return {tool,args:call.arguments,query}
      })
      const planWrites=operations.filter(({tool})=>deliverableTools.includes(tool)&&
        (tool.name==='create_tasks'||tool.name==='arrange_tasks'))
      if(planWrites.length>1){
        const preview=structuredClone(r)
        for(const {tool,args} of planWrites)tool.run(preview,args,node)
      }
      let modified=false
      return operations.map(({tool,args,query},i)=>{
        let result:string
        try{
          // The on-disk snapshot precedes this batch. Queries following a
          // write must see the same updated request as the preview.
          if(!modified&&handoff&&tool===readTools[0])result=JSON.stringify(handoff.workflow)
          else if(!modified&&handoff&&tool===readTools[1]){
            if(typeof args.id!=='number')throw Error('请提供任务编号')
            const task=handoff.workflow.tasks.find(t=>t.id===args.id)
            if(!task)throw Error('找不到任务 T'+args.id)
            const current=get(r,args.id)
            if(current.rev!==task.rev)throw Error('任务版本已变化，请重新读取项目交接文件。')
            // The shared handoff is a summary. Explicit queries request full
            // files, baselines and test output for the referenced revision.
            result=tool.run(r,args,node)
          }else result=tool.run(r,args,node)
          if(!query)modified=true
        }
        catch(error){onAction?.(calls[i],'failed');throw error}
        onAction?.(calls[i],'done')
        if(!query)receipt?.(result)
        return {name:tool.name,query,result}
      })
    }
  }
}
