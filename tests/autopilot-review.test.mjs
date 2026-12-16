import assert from 'node:assert/strict'
import {mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {accepted} from '../scripts/autopilot/protocol.mjs'
import {completeReview,reviewContext,writeReview} from '../scripts/autopilot/review.mjs'
import {developWave} from '../scripts/autopilot/team.mjs'

test('a review issue needs new evidence to close and two stalled rounds lead to root-cause analysis',t=>{
  const root=mkdtempSync(join(tmpdir(),'ply review '))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const state={id:'0123456789',rounds:[]}
  const plan={criteria:['恢复原任务'],risks:[{severity:'high',risk:'任务草稿丢失',
    criteria:[1],files:['workflow.mjs'],verification:'重启后检查原任务'}]}
  const judgment={verdict:'pass',summary:'检查恢复',findings:[],
    criteria:[{id:1,met:true,evidence:'重启后检查'}]}
  const issue={id:'',status:'open',severity:'high',problem:'会话未恢复',evidence:'workflow.mjs:42 恢复后任务为空'}
  const record=(round,result,failed)=>state.rounds.push({round,commit:'commit-'+round,review:{result},failed})
  const first=reviewContext(state,1)
  assert.equal(first.mode,'full')
  record(1,completeReview({...judgment,verdict:'repair',issues:[issue]},first),true)
  const second=reviewContext(state,2)
  assert.equal(second.previousCommit,'commit-1')
  assert.equal(second.mode,'incremental')
  const omitted=completeReview({...judgment,issues:[]},second)
  assert.equal(accepted(omitted,plan),false)
  record(2,omitted,true)
  const third=reviewContext(state,3)
  assert.equal(third.mode,'root-cause')
  assert.equal(third.previousCommit,'commit-2')
  assert.equal(third.issues[0].commit,'commit-1')
  assert.throws(()=>completeReview({...judgment,issues:[]},third),/根因/)
  const resolved=completeReview({...judgment,rootCause:'统一恢复时选择任务的来源',
    issues:[{...issue,id:third.issues[0].id,status:'resolved',evidence:'restart.test.mjs:9 恢复原任务通过'}]},third)
  assert.equal(accepted(resolved,plan),true)
  record(3,resolved,false)
  const report=writeReview({root,state},plan,3)
  assert.deepEqual(report.open,[])
  const text=readFileSync(join(root,report.path),'utf8')
  assert.match(text,/任务草稿丢失/)
  assert.match(text,/commit-1 · workflow\.mjs:42/)
  assert.doesNotMatch(text,/commit-2 · workflow\.mjs:42/)
  assert.match(text,/commit-3 · restart\.test\.mjs:9/)
  assert.match(text,/统一恢复时选择任务的来源/)
})

test('a free development slot starts independent work while an overlapping task waits for merge',{timeout:2000},async()=>{
  const tasks=[
    {id:'first',files:['src/workflow']},
    {id:'short',files:['tools.mjs']},
    {id:'dependent',files:['src/workflow/state.mjs']},
    {id:'ready',files:['README.md']}
  ].map(task=>({...task,started:Promise.withResolvers(),finished:Promise.withResolvers()}))
  const [first,short,dependent,ready]=tasks
  const entered=[],merged=[]
  const run=developWave(tasks,2,task=>{
    entered.push(task.id)
    task.started.resolve()
    return task.finished.promise
  },task=>merged.push(task.id))
  await Promise.all([first.started.promise,short.started.promise])
  short.finished.resolve()
  await ready.started.promise
  assert.deepEqual(entered,['first','short','ready'])
  assert.deepEqual(merged,['short'])
  first.finished.resolve()
  await dependent.started.promise
  assert.deepEqual(merged,['short','first'])
  dependent.finished.resolve()
  ready.finished.resolve()
  await run
  assert.deepEqual(new Set(merged),new Set(tasks.map(task=>task.id)))
})

test('non-blocking observations are reported without repair, but cannot dismiss an existing blocker',t=>{
  const root=mkdtempSync(join(tmpdir(),'ply review advisory '))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const plan={criteria:['复用上游菜单，候选缺失时保留原有入口']}
  const base={verdict:'pass',summary:'入口行为符合约定',findings:[],
    criteria:[{id:1,met:true,evidence:'menu.test.mjs:8 通过'}]}
  const example={id:'',status:'non-blocking',severity:'medium',
    problem:'上游异常域名可另行治理，未改变当前跳转契约',evidence:'menu.mjs:12 透传既有候选'}
  const result=completeReview({...base,issues:[example]})
  assert.equal(accepted(result,plan),true)
  assert.deepEqual(result.findings,[])
  const state={id:'cafebabe12',rounds:[{round:1,commit:'candidate',review:{result}}]}
  assert.deepEqual(reviewContext(state,2).issues,[])
  const report=writeReview({root,state},plan,1)
  assert.deepEqual(report.open,[])
  assert.match(readFileSync(join(root,report.path),'utf8'),/非阻断/)

  const prior={...example,id:'R1-1',status:'open',problem:'缺少候选时删除了旧入口'}
  assert.throws(()=>completeReview({...base,issues:[{...prior,status:'non-blocking'}]},{issues:[prior]}),
    /审查问题需要/)
  assert.throws(()=>completeReview({...base,issues:[{...example,id:'check'}]},{otherIssues:[{id:'check'}]}),
    /审查问题需要/)
  const blocker=completeReview({...base,issues:[{...prior,id:''}]})
  assert.equal(accepted(blocker,plan),false)
  assert.equal(blocker.verdict,'repair')
})
