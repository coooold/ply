import {guidance,soloGuidance} from '../src/domain/automation.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import {deliverySelection} from '../src/application/commitDelivery.ts'
import {seed} from '../src/data/seed.ts'
import {conversationOptions} from '../src/domain/agents.ts'
import {nextDeliveryNode} from '../src/domain/autoDelivery.ts'
import {nodeCapability,selectNode} from '../src/domain/requestFlow.ts'
import {createRequirement} from '../src/domain/requirements.ts'
import {attributeChanges,readyTurns} from '../src/domain/taskRuns.ts'
import {done,newTask,request} from '../src/domain/workflow.ts'
import {conversationTools} from '../src/ui/conversationTools.ts'

const projectRoot='/projects/routing',root='/worktrees/routing-migration'
const branch='feature/routing-migration',head='ad3c71b'
const project={name:'routing',root:projectRoot}
const gitFlow={id:'routing-migration',mode:'worktree',merge:false,workspaces:[
  {projectRoot,workspaceRoot:root,projectId:'routing',defaultBranch:'main',branch,mode:'worktree'}
]}

test('已有计划且无待开发任务时，可从原评审会话委托交付，不重跑已验收任务',async()=>{
  const w=seed()
  w.projects=[project]
  const r=createRequirement(w,'围栏查询迁移到 Go',[project],structuredClone(gitFlow))
  const advance={name:'advance_node',arguments:{summary:'节点成果已保存'}}
  for(const [node,markdown] of [
    ['product','# 围栏查询\n## 目标\n迁移接口，保持响应一致。\n## 验收\n同坐标命中同一围栏。'],
    ['technical','# 实现\n用 Go 实现同一查询。\n## 验证\n比对围栏内外响应。']
  ]){
    selectNode(w,r,node)
    nodeCapability(r,node).execute([{name:'write_plan',arguments:{document:node,markdown}},advance])
  }
  selectNode(w,r,'plan')
  nodeCapability(r,'plan').execute([
    {name:'create_tasks',arguments:{tasks:[{name:'迁移查询接口',project:project.name,deps:[],goTests:[['./fence']]}]}},
    {name:'advance_node',arguments:{summary:'沿用已确认的编排，只做本地验证。'}}
  ])

  // Persisted work from before this delegation, not work done by this tool call.
  const task=r.tasks.find(task=>task.kind==='开发')
  assert.throws(()=>selectNode(w,r,'review'),{key:'chat.flow.tasksNotAccepted'})
  assert.equal(r.activeNode,'plan')
  assert.equal(r.flow.sessions.review,undefined)
  assert.equal(JSON.parse(guidance(w,r,task)).开发计划交接,'沿用已确认的编排，只做本地验证。')
  assert.deepEqual(task.goTests,[['./fence']])
  const run={rev:task.rev,runner:'go test -json -count=1 ./fence',output:'TestFenceBoundary passed',
    passed:true,at:'2026-12-12T09:00:00Z'}
  Object.assign(task,{phase:'已验收',review:task.rev,test:task.rev,accepted:task.rev,
    run,evidence:'TestFenceBoundary passed',
    qualityLog:[{rev:task.rev,stage:'审查',passed:true,at:run.at,by:'Claude',summary:'边界行为一致'}]})
  const review=selectNode(w,r,'review')
  review.messages.push({from:'Codex',text:'此前已核对迁移范围，整体评审尚未提交。'})
  review.draft='请另外比较空查询的响应。'
  const history=structuredClone(review.messages),results=structuredClone(r.flow.results)
  const {id:taskId,rev,accepted}=task
  const evidence=structuredClone(task.run)
  const readyForReview=()=>nextDeliveryNode(r)==='review'||
    readyTurns(w,[]).some(target=>target.node==='review'&&target.channel===review)
  assert.equal(readyForReview(),false,'未委托时不自动发起整体评审')

  for(const id of ['delegate','delegate-again']){
    const turn={id,at:1,text:'请继续这个需求并自动完成交付。',options:conversationOptions(review)}
    const tools=conversationTools(w,{request:r,node:'review',channel:review,title:'代码评审'},turn,
      {edit:fn=>{fn();return true}})
    await tools.execute({name:'set_request_delivery',arguments:{enabled:true}})
    assert.equal(readyForReview(),true,'没有开发候选时，接着完成原会话的整体评审')
  }

  assert.deepEqual(w.requests.map(({id})=>id),[gitFlow.id])
  assert.deepEqual(r.gitFlow,gitFlow)
  assert.equal(r.activeNode,'review')
  assert.equal(r.flow.sessions.review,review)
  assert.deepEqual(review.messages.slice(0,history.length),history)
  assert.equal(review.draft,'请另外比较空查询的响应。')
  assert.deepEqual(r.flow.results,results)
  assert.deepEqual(r.tasks.filter(task=>task.kind==='开发').map(task=>task.id),[taskId])
  assert.equal(task.rev,rev)
  assert.equal(task.accepted,accepted)
  assert.deepEqual(task.run,evidence)
  assert.equal(task.talk.queue?.length??0,0)
  assert.equal(done(task),true)
  assert.ok((review.queue?.length??0)<=1,'重复委托不能重复安排整体评审')
})

test('项目记忆随原仓库和已绑定的工作树进入会话，不混入其他项目',()=>{
  const w=seed()
  const other={name:'billing',root:'/projects/billing'}
  w.projects=[project,other]
  const flow={...structuredClone(gitFlow),workspaces:[...gitFlow.workspaces,
    {projectRoot:other.root,workspaceRoot:other.root,projectId:other.name,defaultBranch:'main',branch:'main',mode:'worktree'}
  ]}
  const r=createRequirement(w,'围栏功能迁移',[project,other],flow)
  const routing={project:project.name,text:'由 Ply 取代 Autospec。'}
  const billing={project:other.name,text:'保留现有架构。'}
  assert.match(JSON.parse(guidance(w,r)).归档知识,/docs\/ply\/knowledge/)
  w.knowledge={[projectRoot]:routing.text,[other.root]:billing.text}
  const task=newTask(r,'在 Go 中实现',project.name,[],[])
  task.scopedProject=true
  assert.deepEqual(JSON.parse(guidance(w,r)).项目知识,[routing,billing])
  assert.deepEqual(JSON.parse(guidance(w,r,task)).项目知识,[routing])
  const chat=w.chats[0]??{}
  for(const path of [projectRoot,root]){
    assert.deepEqual(JSON.parse(soloGuidance(w,{...chat,projects:[{name:project.name,root:path}]})).项目知识,[routing])
  }
  assert.equal(soloGuidance(w,{...chat,projects:[]}), '')
})

function snapshotOf(after,afterVersion){
  return {root,path:'fence.go',head,branch:'refs/heads/'+branch,status:'modified',
    before:'const radius = 100\n',after,beforeVersion:'100644:head-blob',afterVersion}
}

test('归档候选选中验收过的文件，但不认领同路径的验收外改动',async t=>{
  const verified=snapshotOf('const radius = 120\n','100644:verified:verified')
  const cases=[
    {name:'任务开始前已有用户改动',
      before:[snapshotOf('const radius = 100\n// 用户未提交的调试注释\n','100644:before:before')],
      accepted:snapshotOf('const radius = 120\n// 用户未提交的调试注释\n','100644:mixed:mixed')},
    {name:'验收后用户又改写同一个文件',before:[],accepted:verified,
      live:snapshotOf('const radius = 180\n','100644:later:later')}
  ]
  function requirementWithChange(before,accepted){
    const r=request('围栏查询迁移',project.name)
    Object.assign(r,{id:gitFlow.id,autoDeliver:true,gitFlow:structuredClone(gitFlow),
      primaryRoot:root,projects:[project.name],projectRoots:[root]})
    const task=newTask(r,'迁移查询接口',project.name,[],[])
    attributeChanges(r,task,before,[accepted])
    Object.assign(task,{phase:'已验收',review:task.rev,test:task.rev,accepted:task.rev})
    return r
  }
  const select=(r,live)=>deliverySelection(r,root,live.branch,head,[live])
  assert.deepEqual(select(requirementWithChange([],verified),verified).map(file=>[file.path,file.after]),
    [['fence.go','const radius = 120\n']])
  for(const {name,before,accepted,live=accepted} of cases)await t.test(name,()=>{
    const r=requirementWithChange(before,accepted)
    let selected
    try{selected=select(r,live)}
    catch(error){
      // Refusing to produce a candidate is also safe, provided the conflict is identifiable.
      assert.match(String(error),/fence\.go/)
      return
    }
    assert.deepEqual(selected.map(file=>file.path),[],'归属不明的同路径变动不得进入提交候选')
  })
})
