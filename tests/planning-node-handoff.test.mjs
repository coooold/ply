import assert from 'node:assert/strict'
import test from 'node:test'
import {seed} from '../src/data/seed.ts'
import {nodeCapability} from '../src/domain/requestFlow.ts'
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
