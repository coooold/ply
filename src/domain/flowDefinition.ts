import type {RepairRound} from './reviewPolicy.ts'
import type {Thread} from './workflow.ts'
import {planFiles,type PlanDocument} from './planFiles.ts'
import {createI18n} from '../i18n/messages.ts'
import type {MessageKey} from '../i18n/registry.ts'

export type FlowNode = {
  id:string
  title:string
  instruction:string
  tools?:string[]
  document?:string
}
export type FlowDefinition = {id:string, nodes:FlowNode[]}
export type RequestFlow = {
  definition:FlowDefinition
  current:string|null
  sessions:Record<string,Thread>
  results:Record<string,string>
  reviewRepairs?:{summary:string,taskIds:number[],history?:RepairRound[]}
  reviewVerdict?:'pass'|'pass_with_notes'
}

// Match only shipped instructions when opening older requests; keep user-edited instructions.
const legacyPlanInstruction='将方案拆成可独立执行的开发任务，说明验收方式，核对已有任务和技术方案依赖，用 create_tasks 创建缺少的任务并指定真实依赖。'
const planTreeInstruction='先查看 workflow.plan.tasks 中的已有任务。按可验收的交付范围组织顶层任务，将具体工作拆为子任务。用 create_tasks 创建缺少的任务，为子任务填写 parentId。用 arrange_tasks 调整已有任务的层级和同级顺序。用 deps 单独指定真实执行依赖，层级和顺序不决定依赖。'
const legacyReviewInstruction='按方案和验收条件检查实际代码变更、测试证据和回归风险。给出带文件位置的评审结论。'
const legacyReviewEnd='尚未实现或有待修复项时列出阻塞原因，留在本节点。'
const legacyInstructions:Readonly<Record<string,readonly string[]>>={
  product:['结合需求和已有产品方案明确用户场景、范围和可验证的验收条件。用 write_plan 保存完整产品方案，再推进节点。'],
  technical:['依据 upstreamPlans 中已保存的产品方案和项目现状设计接口、实现步骤、项目分工及验证方式。用 write_plan 保存完整技术方案，再推进节点。','依据 upstreamPlans 完成技术方案。'],
  plan:[legacyPlanInstruction,'将方案拆成可独立执行的开发任务，说明验收方式，核对已有任务和技术方案依赖。'+planTreeInstruction,'依据 upstreamPlans 和 workflow.plan 拆解开发计划。'],
  review:['完成整体 CR。',legacyReviewInstruction+legacyReviewEnd,
    legacyReviewInstruction+'有关联项目时，用文件工具将完整离线会议报告写到技术方案旁的 review.html。'+legacyReviewEnd],
  archive:['核对任务验收、代码评审和测试结果，汇总方案、交付版本和验证记录。用 advance_node 提交归档摘要，Ply 会检查关联仓库的待提交改动。有阻塞时说明原因，处理后在本节点重试。']
}

export function nodeReached(flow:RequestFlow,id:string){
  return flow.current===id||Object.hasOwn(flow.results,id)
}

export function archived(flow:RequestFlow|undefined){
  return flow?.current===null&&Object.hasOwn(flow.results,'archive')
}

export function archivePending(flow:RequestFlow|undefined){
  return !!flow?.definition.nodes.some(node=>node.id==='archive')&&!archived(flow)
}

export const defaultFlow:FlowDefinition = {
  id:'requirement-v1',
  nodes:[
    {id:'product',title:'产品方案设计',document:planFiles.product,tools:['write_plan'],
      instruction:'完成产品方案。'},
    {id:'technical',title:'技术方案设计',document:planFiles.technical,tools:['write_plan'],
      instruction:'完成技术方案。'},
    {id:'plan',title:'开发计划拆解',tools:['create_tasks','arrange_tasks'],
      instruction:'拆解开发计划。'},
    {id:'review',title:'代码评审',instruction:'按 reviewContext 评审。首审全量，返修后默认只复查未决问题、修复差异与相关回归。'},
    {id:'archive',title:'需求归档',instruction:'完成需求归档。'}
  ]
}

type PlanningStep={upstream:readonly PlanDocument[]}&(
  {document:PlanDocument}|{developmentTasks:true}
)
const planningSteps:ReadonlyMap<string,PlanningStep>=new Map<string,PlanningStep>([
  ['product',{document:'product',upstream:[]}],
  ['technical',{document:'technical',upstream:['product']}],
  ['plan',{developmentTasks:true,upstream:['product','technical']}]
])

export function planningStep(definition:FlowDefinition,id:string){
  if(definition.id===defaultFlow.id)return planningSteps.get(id)
}

const nodeRequests=new Map<string,MessageKey>([
  ['product','chat.request.product'],
  ['technical','chat.request.technical'],
  ['plan','chat.request.plan'],
  ['review','chat.request.review'],
  ['archive','chat.request.archive']
])

// This is the user-facing Chat input; node instructions stay in the harness context.
export function nodePrompt(definition:FlowDefinition,node:FlowNode,translate=createI18n(undefined).t,resume=false){
  const request=definition.id===defaultFlow.id?nodeRequests.get(node.id):undefined
  return !resume&&request?translate(request):
    translate(resume?'chat.request.resume':'chat.request.start',{name:nodeTitle(definition,node,translate)})
}

const nodeTitles=new Map<string,MessageKey>([
  ['product','chat.node.product'],
  ['technical','chat.node.technical'],
  ['plan','chat.node.plan'],
  ['review','chat.node.review'],
  ['archive','chat.node.archive']
])

export function nodeTitle(definition:FlowDefinition,node:FlowNode,translate:ReturnType<typeof createI18n>['t']){
  const key=nodeTitles.get(node.id)
  const original=defaultFlow.nodes.find(item=>item.id===node.id)
  return key&&definition.id===defaultFlow.id&&node.title===original?.title?translate(key):node.title
}

export function upgradePlanningDefinition(definition:FlowDefinition):FlowDefinition{
  if(definition.id!==defaultFlow.id)return definition
  const nodes=definition.nodes.map(node=>{
    const builtIn=defaultFlow.nodes.find(item=>item.id===node.id)
    const stock=!!builtIn&&(legacyInstructions[node.id]?.includes(node.instruction)||node.instruction===builtIn.instruction)
    const instruction=stock?builtIn.instruction:node.id==='plan'&&node.instruction.endsWith(' '+planTreeInstruction)?
      node.instruction.slice(0,-planTreeInstruction.length-1):node.instruction
    const tools=node.tools
    if(node.id==='plan'&&tools?.includes('create_tasks')&&!tools.includes('arrange_tasks'))
      return {...node,tools:[...tools,'arrange_tasks'],instruction}
    return instruction===node.instruction?node:{...node,instruction}
  })
  return nodes.some((node,i)=>node!==definition.nodes[i])?{...definition,nodes}:definition
}

export function createFlow(definition:FlowDefinition=defaultFlow):RequestFlow{
  const ids=definition.nodes.map(node=>node.id)
  if(!ids.length||new Set(ids).size!==ids.length||ids.some(id=>!id.trim()||id in Object.prototype))
    throw Error('流程节点需要唯一的标识')
  return {definition:structuredClone(upgradePlanningDefinition(definition)),current:ids[0],sessions:{},results:{}}
}
