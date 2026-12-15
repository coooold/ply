import {test} from 'node:test'
import assert from 'node:assert/strict'
import {seed, upgrade} from '../src/data/seed.ts'
import {schedule, done, request, newTask, file, take, release, advance} from '../src/domain/workflow.ts'

test('升级标记已完成的旧人工 Git 验收，保留进度、下游任务、草稿和偏好',()=>{
  const w=seed(),r=request('记录导入','records')
  w.requests.push(r)
  w.queue=[]
  w.settings={chat:'Claude'}
  w.limit=4
  r.talk.draft='原草稿'
  const t=newTask(r,'导入脚本','records',[],[file('import.js','export const version = 1')])
  advance(r,t)
  advance(r,t)
  advance(r,t,'按两份含重名数据的输入核对导入行数')
  advance(r,t)
  const dependent=newTask(r,'登记导入记录','records',[t.id],[file('report.md','核对日期区间')])
  for (const step of ['', '', '对照导出报表核对日期区间与记录数', '']) advance(r,dependent,step)
  take(r,dependent)
  dependent.draft[0]+='\n人工补充说明'
  t.root='/workspace/records'
  upgrade(w)
  assert.equal(w.limit,4)
  assert.equal(w.settings.workspace,'本地工作区')
  assert.equal(w.settings.chat,'Claude')
  assert.equal(r.talk.draft,'原草稿')
  assert.equal(w.queue,undefined)
  assert.ok(done(t))
  assert.equal(t.rev,1)
  assert.equal(t.legacyManualAcceptance,t.rev)
  assert.equal(t.planningEvents.find(event=>event.kind==='测试通过').detail,'按两份含重名数据的输入核对导入行数')
  assert.match(t.planningEvents.find(event=>event.kind==='已验收'&&event.rev===1).detail,/历史人工验收/)
  assert.equal(dependent.rev,1)
  assert.ok(done(dependent))
  assert.match(dependent.draft[0],/人工补充说明/)
  assert.deepEqual(upgrade(structuredClone(w)),w)
  dependent.draft[0]=dependent.files[0].text
  release(r,dependent)
  take(r,t)
  t.draft[0]+='\nexport const revision = 2'
  release(r,t,true)
  assert.notEqual(t.legacyManualAcceptance,t.rev)
  assert.equal(schedule(w).rows.find(row=>row.t===dependent).status,'等待依赖')
  advance(r,t)
  assert.throws(()=>advance(r,t,'按两份输入核对行数'),/项目测试/)
})

test('升级旧需求时仅清理已被后续成功澄清取代的失败断点',()=>{
  const w=seed(),r=request('接口迁移','api')
  w.requests.push(r)
  const session=r.flow.sessions.product={agent:'Codex',draft:'待补充',messages:[
    {from:'我',text:'迁移接口',trace:{outcome:'failed'}}],
    hold:'失败',interrupted:{index:0,turn:{text:'迁移接口'}}}
  upgrade(w)
  assert.equal(session.hold,'失败')
  session.messages.push({from:'我',text:'沿用现有消费组',trace:{outcome:'done'}},{from:'Codex',text:'已确认'})
  upgrade(w)
  assert.equal(session.interrupted,undefined)
  assert.equal(session.hold,undefined)
  assert.equal(session.messages[1].text,'沿用现有消费组')
  assert.equal(session.draft,'待补充')
  assert.ok(!session.queue?.length)
})
