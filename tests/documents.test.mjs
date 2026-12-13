import {test} from 'node:test'
import assert from 'node:assert/strict'
import {seed} from '../src/data/seed.ts'
import {request,newTask,storeDocument,file,release,take,openTask} from '../src/domain/workflow.ts'
import {editDocument} from '../src/domain/documents.ts'
import {explorerProjects} from '../src/domain/explorer.ts'

test('多个任务顺序修改共享文件，草稿互斥、版本独立，旧快照不能覆盖新版本',()=>{
  const w=seed(),r=request('审批','web')
  w.requests.push(r)
  const a=newTask(r,'校验','web',[],[]),b=newTask(r,'文案','web',[],[])
  const doc={name:'web',path:'src/index.ts',source:file('src/index.ts','first')}
  storeDocument(r,doc)
  openTask(w,0,a)
  editDocument(w,a,doc)
  a.draft[0]='second'
  assert.throws(()=>editDocument(w,b,doc),/人工写入方/)
  assert.deepEqual(b.files,[])
  release(r,a)
  assert.equal(r.documents[0].source.text,'second')
  openTask(w,0,b)
  editDocument(w,b,r.documents[0])
  assert.deepEqual(b.draft,['second'])
  b.draft[0]='third'
  release(r,b)
  assert.equal(a.files[0].text,'second')
  assert.equal(b.files[0].base,'second')
  assert.equal(r.documents[0].source.text,'third')
  assert.throws(()=>take(r,a),/同步工作区/)
  assert.equal(explorerProjects(r,[])[0].children.find(x=>x.name==='src').children.length,1)
})
