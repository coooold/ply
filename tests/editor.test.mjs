import {test} from 'node:test'
import assert from 'node:assert/strict'
import {EditorState} from '@codemirror/state'
import {history,redo,undo} from '@codemirror/commands'
import {preserveLineEndings,sourceText} from '../src/ui/editorLineEndings.ts'
import {seed} from '../src/data/seed.ts'
import {selectNode} from '../src/domain/requestFlow.ts'
import {createRequirement} from '../src/domain/requirements.ts'
import {search} from '../src/domain/search.ts'
import {closeDocument,migrateRequestEditors,openTaskSession,selectDocument,sessionEditor} from '../src/domain/sessionEditor.ts'
import {openTask,thread} from '../src/domain/workflow.ts'

test('editing preserves LF, CRLF, CR and mixed line separators',()=>{
  for(const separator of ['\n','\r\n','\r']){
    const text=['abc','def',''].join(separator)
    const state=EditorState.create({doc:text,extensions:preserveLineEndings(text)})
    assert.equal(sourceText(state),text)
    const {state:edited}=state.update({changes:{from:2,insert:'\n'}})
    assert.equal(sourceText(edited),['ab','c','def',''].join(separator))
  }
  const text='abc\r\ndef\nghi\rjkl'
  const state=EditorState.create({doc:text,extensions:preserveLineEndings(text)})
  assert.equal(sourceText(state),text)
  const {state:edited}=state.update({changes:[{from:0,insert:'→'},{from:7,insert:'\nz'}]})
  assert.equal(sourceText(edited),'→abc\r\ndef\r\nz\nghi\rjkl')
})

test('undo restores the original mixed separator and redo removes it again',()=>{
  const text='abc\r\ndef\nghi\rjkl'
  let state=EditorState.create({doc:text,extensions:[history(),preserveLineEndings(text)]})
  const dispatch=transaction=>{state=transaction.state}
  dispatch(state.update({changes:{from:7,to:8},userEvent:'delete.selection'}))
  assert.equal(sourceText(state),'abc\r\ndefghi\rjkl')
  assert.equal(undo({state,dispatch}),true)
  assert.equal(sourceText(state),text)
  assert.equal(redo({state,dispatch}),true)
  assert.equal(sourceText(state),'abc\r\ndefghi\rjkl')
})

test('task and workflow conversations share tabs and preserve the active file',()=>{
  const w=seed(),r=createRequirement(w,'商品查询',[])
  const {editor,documentPath:product}=sessionEditor(w)
  assert.equal(product.path,'product.md')
  product.draft='产品修改'
  const technical=sessionEditor(w).files.find(f=>f.path==='technical.md')
  selectDocument(editor,technical)
  openTask(w,0,r.tasks[0])
  assert.equal(sessionEditor(w).documentPath.path,'technical.md')
  r.flow.results={product:'产品方案已完成',technical:'技术方案已完成'}
  r.flow.current='plan'
  selectNode(w,r,'plan')
  assert.equal(sessionEditor(w).documentPath.path,'technical.md')
  selectNode(w,r,'product')
  assert.equal(sessionEditor(w).documentPath,product)
  assert.equal(sessionEditor(w).documentPath.draft,'产品修改')
  assert.equal(sessionEditor(w).tabs.length,2)
  openTaskSession(w,0,r.tasks[1])
  assert.equal(sessionEditor(w).documentPath.path,'technical.md')
  openTaskSession(w,0,r.tasks[0])
  assert.equal(sessionEditor(w).documentPath,product)

  const other=createRequirement(w,'订单导出',[])
  assert.notEqual(sessionEditor(w).editor,editor)
  assert.equal(sessionEditor(w).documentPath.draft,undefined)
  assert.equal(sessionEditor(w).editor,other.editor)
  w.chats.push({...thread(),title:'独立会话'})
  w.chat=0
  assert.equal(sessionEditor(w).editor,w.chats[0].editor)
  assert.equal(sessionEditor(w).documentPath,null)

  openTask(w,0,r.tasks[0])
  for(const tab of [...editor.tabs])closeDocument(editor,tab)
  openTask(w,0,r.tasks[1])
  assert.equal(sessionEditor(w).documentPath,null)
  assert.equal(sessionEditor(JSON.parse(JSON.stringify(w))).documentPath,null)
  selectNode(w,r,'technical')
  assert.deepEqual(editor.tabs.map(tab=>tab.path),['technical.md'])
})

test('Git diffs retain their own tab alongside an unsaved file across session migration',()=>{
  const w=seed(),project={name:'web',root:'C:/fixtures/web'}
  w.projects=[project]
  const r=createRequirement(w,'商品查询',w.projects)
  const file={...project,path:'src/index.ts'}
  const editor=r.editor={tabs:[],active:0}
  selectDocument(editor,file).draft='work in progress'
  const diff=selectDocument(editor,{...file,diff:'git'})
  assert.equal(selectDocument(editor,{...file,diff:'git'}),diff)
  assert.equal(diff.draft,undefined)
  r.tasks[0].talk.editor={tabs:[{...file}],active:0}
  const restored=JSON.parse(JSON.stringify(w))
  migrateRequestEditors(restored)
  const session=sessionEditor(restored)
  assert.equal(session.tabs.length,2)
  assert.equal(session.documentPath.diff,'git')
  closeDocument(session.editor,session.documentPath)
  assert.equal(sessionEditor(restored).documentPath.draft,'work in progress')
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
  r.tasks[1].talk.editor={active:0,tabs:[{name:'需求文档',path:'technical.md'}]}

  assert.equal(migrateRequestEditors(w),true)
  assert.equal(migrateRequestEditors(w),false)
  assert.equal(preferred.editor,undefined)
  assert.equal(r.tasks[0].talk.editor,undefined)
  assert.equal(r.tasks[1].talk.editor,undefined)
  assert.equal(sessionEditor(w).documentPath.draft,'const selectedDraft = 2')
  assert.equal(sessionEditor(w).tabs.filter(tab=>tab.path===code.path).length,1)
  const technical=r.editor.tabs.find(tab=>tab.path.endsWith('/technical.md'))
  assert.equal(technical.root,project.root)
  assert.equal(technical.path,'.ply2/requirements/'+r.id+'/technical.md')
  assert.equal(r.documents[0].source.text,'const recoveredDraft = 3')
  assert.equal(r.documents[0].source.base,original.text)

  openTask(w,0,r.tasks[1])
  assert.equal(search(w,'selectedDraft')[0].document.path,code.path)
  assert.equal(search(w,'recoveredDraft')[0].document.path,r.documents[0].path)
  assert.equal(sessionEditor(JSON.parse(JSON.stringify(w))).documentPath.draft,'const selectedDraft = 2')
})
