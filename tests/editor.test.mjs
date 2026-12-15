import {test} from 'node:test'
import assert from 'node:assert/strict'
import {savePlan,syncPlans} from '../src/application/planActions.ts'
import {seed} from '../src/data/seed.ts'
import {selectNode} from '../src/domain/requestFlow.ts'
import {createRequirement} from '../src/domain/requirements.ts'
import {search} from '../src/domain/search.ts'
import {migrateRequestEditors,sessionEditor} from '../src/domain/sessionEditor.ts'
import {openTask} from '../src/domain/workflow.ts'

test('方案编辑立即更新正式文档，正在读取的旧磁盘内容不会覆盖连续编辑',async()=>{
  const w=seed(),project={name:'web',root:'C:/fixtures/web'}
  w.projects=[project]
  const r=createRequirement(w,'商品查询',w.projects)
  const [task]=r.tasks,[source]=task.files
  const edit=fn=>{fn();return true}
  const reading=Promise.withResolvers(),started=Promise.withResolvers()
  const writes=[]
  let reads=0
  const previous=globalThis.window
  globalThis.window={__TAURI__:{core:{invoke:async(command,args)=>{
    if(command==='read_plan_file'){
      if(++reads===1){started.resolve();return reading.promise}
      return {text:'旧方案',branch:'main',head:'head'}
    }
    assert.equal(command,'write_plan_file')
    writes.push(args)
  }}}}
  try{
    const syncing=syncPlans(r,edit)
    await started.promise
    const first=savePlan(r,task,source,'第一次编辑',edit)
    const last=savePlan(r,task,source,'最终方案',edit)
    assert.equal(source.text,'最终方案')
    reading.resolve({text:'旧方案',branch:'main',head:'head'})
    await Promise.all([syncing,first,last])
    assert.equal(source.text,'最终方案')
    assert.deepEqual(writes.map(({text,expected})=>({text,expected})),[
      {text:'最终方案',expected:{text:'旧方案',head:'head'}}
    ])
  }finally{
    if(previous===undefined)delete globalThis.window
    else globalThis.window=previous
  }
})

test('legacy tabs migrate with their active document and preserve conflicting drafts',()=>{
  const w=seed(),project={name:'web',root:'C:/fixtures/web'}
  w.projects=[project]
  const r=createRequirement(w,'商品查询',w.projects)
  const preferred=selectNode(w,r,'product')
  delete r.editor
  const code={...project,path:'src/index.ts'}
  const original={path:code.path,text:'const savedValue = 1',base:''}
  const readme={...project,path:'README.md'}
  preferred.editor={active:1,tabs:[readme,{...code,original,draft:'const selectedDraft = 2'}]}
  r.tasks[0].talk.editor={active:0,tabs:[{...code,path:'src\\index.ts',original,draft:'const recoveredDraft = 3'}]}
  r.tasks[1].draft=['旧方案']
  r.tasks[1].talk.editor={active:0,tabs:[{name:'需求文档',path:'technical.md',draft:'旧方案',original:{...original}}]}

  assert.equal(migrateRequestEditors(w),true)
  assert.equal(migrateRequestEditors(w),false)
  assert.equal(preferred.editor,undefined)
  assert.equal(r.tasks[0].talk.editor,undefined)
  assert.equal(r.tasks[1].talk.editor,undefined)
  assert.equal(sessionEditor(w).documentPath.draft,'const selectedDraft = 2')
  assert.equal(sessionEditor(w).tabs.filter(tab=>tab.path===code.path).length,1)
  const technical=r.editor.tabs.find(tab=>tab.path.endsWith('/technical.md'))
  assert.equal(technical.draft,undefined)
  assert.equal(technical.original,undefined)
  assert.equal(r.tasks[1].draft,undefined)
  assert.equal(technical.root,project.root)
  assert.equal(technical.path,'.ply/requirements/'+r.id+'/technical.md')
  assert.equal(r.documents[0].source.text,'const recoveredDraft = 3')
  assert.equal(r.documents[0].source.base,original.text)

  openTask(w,0,r.tasks[1])
  assert.equal(search(w,'selectedDraft')[0].document.path,code.path)
  assert.equal(search(w,'recoveredDraft')[0].document.path,r.documents[0].path)
  assert.equal(sessionEditor(JSON.parse(JSON.stringify(w))).documentPath.draft,'const selectedDraft = 2')
})
