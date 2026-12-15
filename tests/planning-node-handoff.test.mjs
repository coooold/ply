import assert from 'node:assert/strict'
import test from 'node:test'
import {seed} from '../src/data/seed.ts'
import {handoffWorkflow,nodeCapability} from '../src/domain/requestFlow.ts'
import {defaultFlow,upgradePlanningDefinition} from '../src/domain/flowDefinition.ts'
import {newTask} from '../src/domain/workflow.ts'
import {createRequirement} from '../src/domain/requirements.ts'
import {LocalizedError} from '../src/i18n/messages.ts'

const brief='导出当前筛选条件命中的订单。'
const product='# 产品方案\n\n## 产品目标\n只导出符合筛选条件的订单。\n\n## 验收条件\n- 筛选无结果时仍可下载表头。'
const technical='# 技术方案\n\n## 实现思路\n导出接口复用列表查询的筛选参数。\n\n## 验证范围\n- 使用同一组参数对比列表与 CSV 行数。'

const call=(name,args={})=>({name,arguments:args})
const advance=summary=>call('advance_node',{summary})
const save=(document,markdown)=>call('write_plan',{document,markdown})

function query(request,node,tool){
  const [output]=nodeCapability(request,node).execute([tool])
  return JSON.parse(output.result)
}

function workflow(request,node){
  return query(request,node,call('get_workflow'))
}

function completeDesign(request,node,markdown){
  return nodeCapability(request,node).execute([save(node,markdown),advance('已保存设计成果')])
}

for(const {node,missing} of [
  {node:'product',missing:'产品方案'},
  {node:'technical',missing:'技术方案'},
  {node:'plan',missing:'开发任务'}
]){
  test(`仅提交摘要且缺少${missing}时，后续节点不能启动`,()=>{
    const request=createRequirement(seed(),brief,[])
    if(node!=='product')completeDesign(request,'product',product)
    if(node==='plan')completeDesign(request,'technical',technical)

    assert.throws(()=>nodeCapability(request,node).execute([advance('准备进入下一步')]),
      LocalizedError,'摘要不能替代本节点的成果')
    const visible=workflow(request,node)
    assert.equal(visible.current,node)
    assert.equal(Object.hasOwn(visible.results,node),false)
  })
}

test('旧技术方案草稿不阻断产品交接，技术方案写入后普通文件草稿仍保留',()=>{
  const w=seed(),project={name:'web',root:'C:/fixtures/web'}
  w.projects=[project]
  const request=createRequirement(w,brief,[project])
  const technicalPath=workflow(request,'product').requirement.plans.find(plan=>plan.document==='technical').path
  const technicalTask=request.tasks.find(task=>task.files.some(file=>file.path==='technical.md'))
  const stalePlanTab={...project,path:technicalPath,draft:'# 旧技术草稿',
    original:{...technicalTask.files[0],path:technicalPath}}
  const codeOriginal={path:'src/orders.ts',text:'export const limit = 10'}
  const codeTab={...project,path:codeOriginal.path,draft:'export const limit = 20',original:codeOriginal}
  request.editor.tabs.push(stalePlanTab,codeTab)

  completeDesign(request,'product',product)
  assert.equal(workflow(request,'technical').current,'technical')
  completeDesign(request,'technical',technical)
  assert.equal(workflow(request,'plan').current,'plan')
  assert.equal(query(request,'plan',call('read_task',{id:technicalTask.id})).files[0].text,technical)
  const planTab=request.editor.tabs.find(tab=>tab.path===technicalPath)
  assert.ok(planTab,'保存方案应保留已打开的标签')
  assert.equal(planTab.draft,undefined)
  assert.equal(planTab.original,undefined)
  assert.deepEqual(request.editor.tabs.find(tab=>tab.path===codeOriginal.path),{
    ...project,path:'src/orders.ts',draft:'export const limit = 20',
    original:{path:'src/orders.ts',text:'export const limit = 10'}
  })
})

test('设计交接读取各自已保存的正文，暂停中的拆解请求可恢复并提交任务树',()=>{
  const request=createRequirement(seed(),brief,[])
  const initial=workflow(request,'product')
  assert.equal(initial.requirement.brief,brief)
  const designId=filename=>{
    const design=initial.tasks.find(task=>task.files.some(file=>file.path.split('/').at(-1)===filename))
    assert.ok(design,`需求应提供独立的 ${filename} 方案文档`)
    return design.id
  }
  const productId=designId('product.md')
  const technicalId=designId('technical.md')
  const document=(node,id)=>query(request,node,call('read_task',{id})).files[0].text

  completeDesign(request,'product',product)
  assert.equal(workflow(request,'technical').current,'technical')
  assert.equal(document('technical',productId),product)
  completeDesign(request,'technical',technical)
  const plan=workflow(request,'plan')
  assert.equal(plan.current,'plan')
  assert.equal(document('plan',productId),product)
  assert.equal(document('plan',technicalId),technical)

  const id=plan.plan.nextTaskId
  const calls=[
    call('create_tasks',{tasks:[
      {name:'复用订单筛选查询',project:'',deps:[]},
      {name:'增加 CSV 下载',project:'',deps:[id]}
    ]}),
    call('arrange_tasks',{moves:[{taskId:id+1,targetId:id,position:'inside'}]}),
    advance('开发任务已拆解')
  ]
  const pending=nodeCapability(request,'plan')
  request.paused=true
  assert.throws(()=>pending.execute(calls),LocalizedError)

  request.paused=false
  assert.equal(workflow(request,'plan').current,'plan')
  assert.deepEqual(workflow(request,'plan').plan.tasks,[])
  const receipts=[]
  nodeCapability(request,'plan').execute(calls,text=>receipts.push(text))
  const after=workflow(request,'review')
  assert.equal(after.current,'review')
  assert.equal(after.results.plan,'开发任务已拆解')
  assert.ok(receipts.some(text=>text.includes('增加 CSV 下载')),'建任务结果应可回显到会话')
  assert.deepEqual(after.plan.tasks,[{id,children:[{id:id+1,children:[]}]}])
  assert.deepEqual(after.tasks.find(task=>task.id===id+1).deps,[id])
  assert.equal(document('review',productId),product)
  assert.equal(document('review',technicalId),technical)
})

test('交接不将停止或失败的旧问题拼接到后续答复，保留已完成成果',()=>{
  const request=createRequirement(seed(),brief,[])
  const task=newTask(request,'CSV 导出','',[],[])
  const question=(text,outcome)=>({from:'我',text,trace:{agent:'Codex',steps:[],duration:0,outcome}})
  task.talk.messages=[
    question('旧需求一：不要传入交接','stopped'),{from:'系统',text:'已停止'},{from:'Codex',text:'停止前的局部结果'},
    question('旧需求二：不要传入交接','failed'),{from:'系统',text:'执行失败'},{from:'Claude',text:'失败后的局部结果'},
    question('新需求：追加 CSV 表头','done'),{from:'Codex',text:'已保存表头'}
  ]
  const workflow=handoffWorkflow(request)
  const item=workflow.tasks.find(entry=>entry.id===task.id)
  assert.deepEqual(item.rounds,[{index:6,input:'新需求：追加 CSV 表头',stage:undefined,agent:'Codex',result:'已保存表头'}])
  const path='handoff.json'
  const node=nodeCapability(request,'product',undefined,{workflow,path})
  const payload=JSON.parse(node.prompt('查看当前工作').split('\n').at(-1))
  const [result]=node.execute([call('get_workflow')])
  assert.equal(payload.workflowPath,path)
  for(const projected of [payload.workflow,JSON.parse(result.result)]){
    const {rounds:_,...expected}=JSON.parse(JSON.stringify(item))
    assert.deepEqual(projected.tasks.find(entry=>entry.id===task.id),expected)
  }
  assert.equal(item.rounds[0].result,'已保存表头')
})

test('旧默认节点使用短指令，同 ID 的自定义角色协议和任务工具仍保留',()=>{
  const definition=structuredClone(defaultFlow)
  const product=definition.nodes.find(node=>node.id==='product')
  product.instruction='结合需求和已有产品方案明确用户场景、范围和可验证的验收条件。用 write_plan 保存完整产品方案，再推进节点。'
  const plan=definition.nodes.find(node=>node.id==='plan')
  plan.tools=['create_tasks']
  plan.instruction='以结算接口为准，先核对财务给出的范围。'
  const next=upgradePlanningDefinition(definition)
  assert.equal(next.nodes.find(node=>node.id==='product').instruction,defaultFlow.nodes[0].instruction)
  const revisedPlan=next.nodes.find(node=>node.id==='plan')
  assert.ok(revisedPlan.instruction.startsWith(plan.instruction))
  assert.deepEqual(revisedPlan.tools,['create_tasks','arrange_tasks'])
  assert.equal(upgradePlanningDefinition(next),next)
})
