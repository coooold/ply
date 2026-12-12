import test from 'node:test'
import assert from 'node:assert/strict'
import {seed} from '../src/data/seed.ts'
import {planDocument,planRequestId,requestPlanPath,withRequestPlanPaths} from '../src/domain/planFiles.ts'
import {createRequirement} from '../src/domain/requirements.ts'
import {nodeCapability} from '../src/domain/requestFlow.ts'
import {request} from '../src/domain/workflow.ts'

test('同一主项目的需求按稳定 ID 使用独立方案目录',()=>{
  const w=seed()
  w.projects=[{name:'应用',root:'C:/ui'},{name:'服务',root:'C:/api'}]
  const first=createRequirement(w,'导出订单',w.projects)
  const other=createRequirement(w,'导出订单',w.projects)
  const product=requestPlanPath(first,'product.md')
  const technical=requestPlanPath(first,'technical.md')
  assert.deepEqual(product,{name:'应用',root:'C:/ui',path:'.ply2/requirements/'+first.id+'/product.md'})
  assert.equal(technical.path,'.ply2/requirements/'+first.id+'/technical.md')
  assert.notEqual(product.path,requestPlanPath(other,'product.md').path)
  assert.equal(requestPlanPath(other,product.path),undefined)
  assert.equal(planRequestId(product.path),first.id)
  assert.equal(planDocument(product.path.replaceAll('/','\\')),'product')
  assert.equal(planDocument('docs/product.md'),undefined)
  first.title='重命名的需求'
  assert.deepEqual(requestPlanPath(structuredClone(first),'product.md'),product)
  assert.equal(requestPlanPath(request('未关联需求',''),'product.md'),undefined)
})

test('Git 工作流 ID 和主工作区沿用于方案路径',()=>{
  const w=seed(),project={name:'应用',root:'C:/ui'}
  w.projects=[project]
  const flow={id:'41bd1db0-1b8a-46d5-aa45-5bb749f26ef0',mode:'worktree',merge:true,workspaces:[{
    projectId:'project',projectRoot:project.root,workspaceRoot:'C:/ui-feature',defaultBranch:'main',branch:'ply2/feature',mode:'worktree'
  }]}
  const r=createRequirement(w,'导出订单',[project],flow)
  assert.equal(r.id,flow.id)
  assert.equal(requestPlanPath(r,'product.md').root,'C:/ui-feature')
})

test('节点及普通任务 Agent 可以引用项目中的方案文件',()=>{
  const r=request('导出订单','应用')
  r.primaryRoot='C:/ui'
  const {path}=requestPlanPath(r,'product.md')
  const capability=nodeCapability(r,'product')
  const prompt=JSON.parse(capability.prompt('完成方案').split('\n').at(-1))
  assert.equal(prompt.workflow.definition.nodes[0].document,'product.md')
  assert.deepEqual(prompt.workflow.requirement.plans[0],{document:'product',project:'应用',path})
  assert.equal(prompt.workflow.tasks[0].files[0].path,path)
  const [read,write]=capability.execute([
    {name:'read_task',arguments:{id:1}},
    {name:'write_plan',arguments:{document:'product',markdown:'# 订单方案'}}
  ])
  assert.equal(JSON.parse(read.result).files[0].path,path)
  assert.equal(write.result,path+' · v2')
  assert.ok(withRequestPlanPaths(r,'完成方案').includes(path))
  assert.equal(withRequestPlanPaths(request('未关联需求',''),'完成方案'),'完成方案')
})

test('升级为每个旧需求分配固定目录，旧项目路径沿用原 ID，重启不重复分配',async()=>{
  const {importLegacyPlans}=await import('../src/data/legacyPlans.ts')
  const {migrateRequestEditors,sessionEditor}=await import('../src/domain/sessionEditor.ts')
  const w=seed(),root='C:/web'
  w.projects=[{name:'web',root}]
  const local=createRequirement(w,'未写入项目的旧需求',w.projects)
  delete local.id
  local.tasks[0].talk.editor={active:0,tabs:[{name:'需求文档',path:'product.md',draft:'保留草稿',original:{...local.tasks[0].files[0]}}]}
  const old=createRequirement(w,'已有项目方案的旧需求',w.projects)
  delete old.id
  const id='030aefb8-108d-477e-a7d6-aaf196fcd607'
  for(const task of old.tasks){
    task.root=root
    task.files[0].path='.ply2/requirements/'+id+'/'+task.files[0].path
  }
  const disk=structuredClone(old.tasks.map(t=>t.files[0]))
  assert.ok(await importLegacyPlans(w,async(_,path)=>disk.find(f=>f.path===path)))
  assert.equal(old.id,id)
  assert.ok(local.id&&local.id!==id)
  assert.ok(migrateRequestEditors(w))
  w.active=0
  const tab=sessionEditor(w).documentPath
  assert.equal(tab.root,root)
  assert.equal(tab.path,'.ply2/requirements/'+local.id+'/product.md')
  assert.equal(tab.original.path,tab.path)
  assert.equal(tab.draft,'保留草稿')
  const restored=JSON.parse(JSON.stringify(w))
  assert.equal(await importLegacyPlans(restored,()=>assert.fail('重复导入')),false)
  assert.equal(migrateRequestEditors(restored),false)
  assert.equal(sessionEditor(restored).documentPath.path,tab.path)
})
