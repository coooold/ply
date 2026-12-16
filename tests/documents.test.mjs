import {test} from 'node:test'
import assert from 'node:assert/strict'
import {seed} from '../src/data/seed.ts'
import {request,newTask,storeDocument,file,release,take,openTask} from '../src/domain/workflow.ts'
import {editDocument} from '../src/domain/documents.ts'
import {explorerProjects, projectTree, visibleProjectTree} from '../src/domain/explorer.ts'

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

test('项目文件视图隐藏已标记条目及后代，重算变更数，重新显示时不丢失文件',()=>{
  const root='/repo',name='repo'
  const changes=['src/main.ts','src/native-hidden.txt','private/nested.txt','src/.deleted'].map(path=>({path,index:' ',worktree:path.endsWith('.deleted')?'D':'M'}))
  const listing={name,root,paths:changes.slice(0,-1).map(change=>change.path),changes,hiddenPaths:['src/native-hidden.txt','private']}
  const virtual={name,root,path:'.local/draft.md',source:file('draft.md','内容')}
  const original=projectTree([listing],[listing],[virtual])
  const [visible]=visibleProjectTree(original,false)
  const windows=process.platform==='win32'
  assert.deepEqual(visible.children.map(node=>node.path), windows?['.local','src']:['src'])
  const src=visible.children.find(node=>node.path==='src')
  assert.deepEqual(src.children.map(node=>node.path),windows?['src/.deleted','src/main.ts']:['src/main.ts'])
  assert.equal(src.changed,windows?2:1)
  assert.equal(visible.changed,src.changed)
  const [shown]=visibleProjectTree(original,true)
  assert.equal(shown.changed,4)
  assert.ok(shown.children.some(node=>node.path==='private'&&node.children[0].path==='private/nested.txt'))
})
