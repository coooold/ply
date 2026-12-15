import test from 'node:test'
import assert from 'node:assert/strict'
import {deliverableTools} from '../src/domain/flowDeliverables.ts'
import {planningHistory,trackPlanning} from '../src/domain/planning.ts'
import {seed} from '../src/data/seed.ts'
import {advance,request,state} from '../src/domain/workflow.ts'

const tool=name=>deliverableTools.find(t=>t.name===name).run
const writePlan=tool('write_plan')
const createTasks=tool('create_tasks')
const product='# 订单导出\n\n## 产品目标\n下载最近一个月的订单\n\n## 验收条件\n- 导出的订单数量等于筛选结果'

test('方案修订保留验证历史并同步快照，重试不增版本，旧副本跟随最新写入',()=>{
  const w=seed(),r=request('订单导出','web')
  w.requests.push(r)
  r.primaryRoot='C:/web'
  const t=r.tasks[0],source=t.files[0]
  const legacy={name:'需求文档',path:source.path,source:{...source}}
  const path='.ply/requirements/'+r.id+'/product.md'
  const current={name:'web',root:r.primaryRoot,path,source:{...source,path}}
  r.documents=[legacy,current]
  writePlan(r,{document:'product',markdown:product})
  advance(r,t)
  advance(r,t)
  advance(r,t,'对照筛选后的订单总数，确认导出范围。')
  const rev=t.rev
  const revised=product+'\n- 支持空结果'
  trackPlanning(w,()=>writePlan(r,{document:'product',markdown:revised}))
  assert.equal(t.rev,rev+1)
  assert.equal(t.review,undefined)
  assert.equal(t.test,undefined)
  assert.equal(t.evidence,undefined)
  assert.deepEqual([source,legacy.source,current.source].map(({text,base})=>[text,base]),
    Array.from({length:3},()=>[revised,product]))
  assert.ok(planningHistory(t).some(event=>event.kind==='测试通过'&&event.rev===rev))

  const unchanged=structuredClone(r)
  assert.equal(writePlan(r,{document:'product',markdown:revised}),path+' · v'+t.rev)
  assert.deepEqual(r,unchanged)

  legacy.source.text='# 尚未核对的方案'
  const latest=revised+'\n- 保留导出日志'
  writePlan(r,{document:'product',markdown:latest})
  assert.equal(t.rev,rev+2)
  assert.deepEqual([source.text,legacy.source.text,current.source.text],[latest,latest,latest])
})

test('跨项目开发任务保留交接和前向依赖，重试稳定且无效批次不落盘',()=>{
  const r=request('订单导出','web')
  r.projects=['web','billing']
  const description='支持导出当前筛选结果。'
  const acceptanceCriteria=['导出内容与筛选结果一致。']
  const args={tasks:[
    {name:'实现导出页面',project:'web',deps:[4,2,4],description,acceptanceCriteria},
    {name:'增加导出接口',project:'billing',deps:[2]}
  ]}
  const automatic={...structuredClone(r),autoDeliver:true}
  createTasks(automatic,args)
  assert.deepEqual(automatic.tasks.slice(2).map(t=>t.deps),[[4],[]])
  const result=createTasks(r,args)
  assert.equal(result,'T3 实现导出页面\nT4 增加导出接口')
  assert.deepEqual(r.tasks.slice(2).map(t=>[t.id,t.project,t.deps,t.kind]),[[3,'web',[4,2],'开发'],[4,'billing',[2],'开发']])
  assert.equal(r.tasks[2].description,description)
  assert.deepEqual(r.tasks[2].acceptanceCriteria,acceptanceCriteria)
  assert.equal(state(r,r.tasks[2]),'等待依赖')
  assert.equal(r.selected,1)
  const persisted=structuredClone(r)
  assert.equal(createTasks(r,args),result)
  assert.throws(()=>createTasks(r,{tasks:[
    {name:'组合验证',project:'web',deps:[6]},
    {name:'校验导出量',project:'billing',deps:[5]}
  ]}),/循环依赖/)
  assert.deepEqual(r,persisted)
})
