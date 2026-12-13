import test from 'node:test'
import assert from 'node:assert/strict'
import {seed} from '../src/data/seed.ts'
import {importLegacyPlans} from '../src/data/legacyPlans.ts'
import {createRequirement} from '../src/domain/requirements.ts'

test('旧版方案导入主工作区，保留修改、验收记录及旧草稿，重启不重复导入',async()=>{
  const w=seed()
  w.projects=[{name:'web',root:'C:/we b'}]
  const r=createRequirement(w,'旧版方案',w.projects)
  const dir='.ply2/requirements/12345678-1234-1234-1234-123456789abc/'
  for(const t of r.tasks){
    t.root=r.primaryRoot
    const f=t.files[0]
    f.path=dir+f.path
    f.head='abc'
    t.talk.editor={active:0,tabs:[{root:t.root,name:'web',path:f.path}]}
  }
  const [product,technical]=r.tasks
  technical.phase='已验收'
  technical.review=technical.test=technical.accepted=technical.rev
  technical.talk.editor.tabs[0].draft='人工草稿'
  const snapshot=technical.files[0].text
  assert.ok(await importLegacyPlans(w,async(root,path)=>({path,text:'外部修改 '+path,base:''})))
  assert.equal(product.files[0].text,'外部修改 '+dir+'product.md')
  assert.equal(technical.files[0].text,snapshot)
  assert.equal(technical.accepted,technical.rev)
  assert.equal(r.documents[0].source.text,'外部修改 '+dir+'technical.md')
  assert.deepEqual(technical.talk.editor.tabs[0],{name:'需求文档',path:'technical.md',draft:'人工草稿'})
  assert.equal(await importLegacyPlans(w,()=>assert.fail('重复导入')),false)
})
