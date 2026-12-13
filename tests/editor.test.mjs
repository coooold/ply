import {test} from 'node:test'
import assert from 'node:assert/strict'
import {EditorState} from '@codemirror/state'
import {preserveLineEndings,sourceText} from '../src/ui/editorLineEndings.ts'
import {seed} from '../src/data/seed.ts'
import {selectNode} from '../src/domain/requestFlow.ts'
import {createRequirement} from '../src/domain/requirements.ts'
import {search} from '../src/domain/search.ts'
import {closeDocument,migrateRequestEditors,selectDocument,sessionEditor} from '../src/domain/sessionEditor.ts'
import {openTask} from '../src/domain/workflow.ts'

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
