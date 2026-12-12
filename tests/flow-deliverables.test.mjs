import test from 'node:test'
import assert from 'node:assert/strict'
import {deliverableTools} from '../src/domain/flowDeliverables.ts'
import {requestFiles} from '../src/domain/explorer.ts'
import {planChildren,removePlanTask} from '../src/domain/planTree.ts'
import {planningHistory,trackPlanning} from '../src/domain/planning.ts'
import {seed} from '../src/data/seed.ts'
import {advance,done,newTask,request,state,storeDocument,take,thread} from '../src/domain/workflow.ts'

const tool=name=>deliverableTools.find(t=>t.name===name).run
const writePlan=tool('write_plan')
const createTasks=tool('create_tasks')
const arrangeTasks=tool('arrange_tasks')
const product='# 订单导出\n\n## 产品目标\n下载最近一个月的订单\n\n## 验收条件\n- 导出的订单数量等于筛选结果'
const technical='# 订单导出设计\n\n## 实现思路\n分页读取筛选后的订单\n\n## 验证范围\n- 对照订单查询结果'

test('写入现有方案文档，同一内容重试时保留版本和任务状态',()=>{
  const r=request('订单导出','web')
  r.projects=['web']
  r.primaryRoot='C:/web'
  const [t]=r.tasks
  const before=t.files[0].text
  const oldRev=t.rev
  const first=writePlan(r,{document:'product',markdown:product})
  assert.equal(t.files[0].text,product)
  assert.equal(t.files[0].base,before)
  assert.equal(t.rev,oldRev+1)
  assert.equal(t.phase,'设计')
  const unchanged=structuredClone(r)
  assert.equal(writePlan(r,{document:'product',markdown:product}),first)
  assert.deepEqual(r,unchanged)
  assert.deepEqual(requestFiles(r).filter(f=>f.path==='.ply2/requirements/'+r.id+'/product.md').map(f=>[f.name,f.root,f.source.text]),[['web',r.primaryRoot,product]])
})

test('同步写入已有方案快照并保留旧验证记录',()=>{
  const w=seed(),r=request('订单导出','web')
  w.requests.push(r)
  const t=r.tasks[0],source=t.files[0]
  storeDocument(r,{name:'web',path:source.path,source:{...source}})
  writePlan(r,{document:'product',markdown:product})
  advance(r,t)
  advance(r,t)
  advance(r,t,'对照筛选后的订单总数，确认导出范围。')
  const rev=t.rev
  trackPlanning(w,()=>writePlan(r,{document:'product',markdown:product+'\n- 支持空结果'}))
  assert.equal(t.rev,rev+1)
  assert.equal(t.review,undefined)
  assert.equal(t.test,undefined)
  assert.equal(t.evidence,undefined)
  assert.equal(r.documents[0].source.text,t.files[0].text)
  assert.equal(r.documents[0].source.base,product)
  assert.ok(planningHistory(t).some(event=>event.kind==='测试通过'&&event.rev===rev))
})

test('方案快照在旧需求文档与项目路径中保持一致，并拒绝覆盖分歧内容',()=>{
  const r=request('订单导出','web')
  r.primaryRoot='C:/web'
  const t=r.tasks[0],source=t.files[0],original=source.text
  const legacy={name:'需求文档',path:source.path,source:{...source}}
  const path='.ply2/requirements/'+r.id+'/product.md'
  const current={name:'web',root:r.primaryRoot,path,source:{...source,path}}
  r.documents=[legacy,current]
  writePlan(r,{document:'product',markdown:product})
  assert.deepEqual([source,legacy.source,current.source].map(({text,base})=>[text,base]),
    Array.from({length:3},()=>[product,original]))

  legacy.source.text='# 尚未核对的方案'
  const before=structuredClone(r)
  assert.throws(()=>writePlan(r,{document:'product',markdown:product+'\n- 支持空结果'}),/方案文档已有其他修改/)
  assert.deepEqual(r,before)
})

test('接管、编辑器草稿及已验收版本阻止覆盖，失败时保留原状态',()=>{
  const r=request('订单导出','web')
  const [t]=r.tasks
  take(r,t)
  t.draft[0]='正在编辑的产品方案'
  const manual=structuredClone(r)
  assert.throws(()=>writePlan(r,{document:'product',markdown:product}),/人工编辑/)
  assert.deepEqual(r,manual)
  delete t.draft

  const draft={name:'web',path:'product.md',draft:'节点会话未保存的草稿'}
  r.flow.sessions.product={...thread(),editor:{tabs:[draft],active:0}}
  const buffered=structuredClone(r)
  assert.throws(()=>writePlan(r,{document:'product',markdown:product}),/人工草稿/)
  assert.deepEqual(r,buffered)
  delete r.flow.sessions.product.editor

  writePlan(r,{document:'product',markdown:product})
  for(const step of ['','','确认订单筛选范围和导出文件列序。',''])advance(r,t,step)
  assert.ok(done(t))
  const accepted=structuredClone(r)
  assert.throws(()=>writePlan(r,{document:'product',markdown:product+'\n- 支持空结果'}),/验收.*修订/)
  assert.deepEqual(r,accepted)
  writePlan(r,{document:'technical',markdown:technical})
  assert.equal(r.tasks[1].files[0].text,technical)
  assert.ok(done(t))
})

test('开发任务保留指定项目与依赖，支持前向引用和重试',()=>{
  const r=request('订单导出','web')
  r.projects=['web','billing']
  const args={tasks:[
    {name:'实现导出页面',project:'web',deps:[4,2,4]},
    {name:'增加导出接口',project:'billing',deps:[2]}
  ]}
  const result=createTasks(r,args)
  assert.equal(result,'T3 实现导出页面\nT4 增加导出接口')
  assert.deepEqual(r.tasks.slice(2).map(t=>[t.id,t.project,t.deps,t.kind]),[[3,'web',[4,2],'开发'],[4,'billing',[2],'开发']])
  assert.equal(state(r,r.tasks[2]),'等待依赖')
  assert.equal(r.selected,1)
  const persisted=structuredClone(r)
  assert.equal(createTasks(r,args),result)
  assert.deepEqual(r,persisted)
  assert.equal(createTasks(r,{tasks:[args.tasks[1],{name:'组合验证',project:'web',deps:[3,4]}]}),'T4 增加导出接口\nT5 组合验证')
})

test('开发计划完全校验后写入，失败输入保留已有任务',()=>{
  const r=request('订单导出','web')
  const existing=newTask(r,'订单接口','web',[2],[])
  const original=structuredClone(r)
  const add=(name,deps,project='web')=>({name,project,deps})
  assert.throws(()=>createTasks(r,{tasks:[add('页面',[2]),add('无此前置',[99])]}),/T99/)
  assert.throws(()=>createTasks(r,{tasks:[add('页面',[5]),add('适配',[4])]}),/循环依赖/)
  assert.throws(()=>createTasks(r,{tasks:[add('页面',[]),add(existing.name,[])]}),/同名任务/)
  assert.throws(()=>createTasks(r,{tasks:[add('页面',[]),add('工具',[],'其他项目')]}),/关联的项目/)
  assert.deepEqual(r,original)
  const unbound=request('不关联项目的需求','')
  unbound.projects=[]
  assert.equal(createTasks(unbound,{tasks:[add('梳理数据',[],'')]}),'T3 梳理数据')
})

test('先创建子任务也能引用同批上级，并保留独立的执行依赖和已分配的编号',()=>{
  const r=request('订单导出','web')
  removePlanTask(r,newTask(r,'弃用方案','web',[],[]))
  const args={tasks:[
    {name:'实现导出页面',project:'web',deps:[2],parentId:5},
    {name:'订单导出',project:'web',deps:[4]}
  ]}
  const result=createTasks(r,args)
  assert.equal(result,'T4 实现导出页面\nT5 订单导出')
  assert.deepEqual(planChildren(r).map(t=>t.id),[5])
  assert.deepEqual(planChildren(r,5).map(t=>[t.id,t.deps]),[[4,[2]]])
  assert.deepEqual(r.tasks.at(-1).deps,[4])
  const original=structuredClone(r)
  assert.equal(createTasks(r,args),result)
  assert.equal(createTasks(r,{tasks:[{name:'实现导出页面',project:'web',deps:[2]}]}),'T4 实现导出页面')
  assert.deepEqual(r,original)
  r.collapsedBranches=['plan:5','plan:4','project:web']
  createTasks(r,{tasks:[{name:'校验分页',project:'web',deps:[],parentId:4}]})
  assert.deepEqual(r.collapsedBranches,['project:web'])
})

test('创建任务拒绝无效上级和层级循环，整批保留原状态',()=>{
  const r=request('订单导出','web')
  const original=structuredClone(r)
  const task=(name,parentId)=>({name,project:'web',deps:[],parentId})
  assert.throws(()=>createTasks(r,{tasks:[task('基础工作'),task('导出页面',2)]}),/上级开发任务 T2/)
  assert.throws(()=>createTasks(r,{tasks:[task('基础工作'),task('导出页面',99)]}),/上级开发任务 T99/)
  assert.throws(()=>createTasks(r,{tasks:[task('基础工作',4),task('导出页面',3)]}),/上下级.*循环/)
  assert.throws(()=>createTasks(r,{tasks:[task('基础工作',3)]}),/上下级.*循环/)
  assert.deepEqual(r,original)
})

test('顺序编排已有任务，错误的后续移动不保留前一次结果',()=>{
  const r=request('订单导出','web')
  createTasks(r,{tasks:[
    {name:'接口',project:'web',deps:[2]},
    {name:'页面',project:'web',deps:[3]},
    {name:'样式',project:'web',deps:[2],parentId:4}
  ]})
  r.collapsedBranches=['plan:3','project:web']
  const original=structuredClone(r)
  const inside={taskId:4,targetId:3,position:'inside'}
  assert.throws(()=>arrangeTasks(r,{moves:[inside,{taskId:3,targetId:5,position:'inside'}]}),/自己的子任务/)
  assert.throws(()=>arrangeTasks(r,{moves:[inside,{taskId:3,targetId:1,position:'after'}]}),/开发任务/)
  assert.deepEqual(r,original)
  const page=r.tasks[3]
  arrangeTasks(r,{moves:[inside,{taskId:5,targetId:4,position:'before'}]})
  assert.equal(r.tasks[3],page)
  assert.deepEqual(r.collapsedBranches,['project:web'])
  assert.deepEqual(planChildren(r,3).map(t=>[t.id,t.deps]),[[5,[2]],[4,[3]]])
  arrangeTasks(r,{moves:[{taskId:5,targetId:3,position:'before'}]})
  assert.deepEqual(planChildren(r).map(t=>t.id),[5,3])
})
