import {test} from 'node:test'
import assert from 'node:assert/strict'
import {savePlan,syncPlans} from '../src/application/planActions.ts'
import {seed} from '../src/data/seed.ts'
import {requestChangeTree,requestFileHistory} from '../src/domain/explorer.ts'
import {selectNode} from '../src/domain/requestFlow.ts'
import {createRequirement} from '../src/domain/requirements.ts'
import {search} from '../src/domain/search.ts'
import {migrateRequestEditors,sessionEditor,syncProjectEntry} from '../src/domain/sessionEditor.ts'
import {newTask,openTask,thread} from '../src/domain/workflow.ts'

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

test('重命名项目文件夹更新所有会话的普通和 Git 差异标签，保留草稿及基线',()=>{
  const w=seed(),project={name:'web',root:'C:/fixtures/web'}
  w.projects=[project]
  const r=createRequirement(w,'商品查询',w.projects)
  const path='src\\nested\\page.html'
  const original={path,text:'<h1>磁盘版本</h1>',base:'<h1>提交版本</h1>',head:'head',branch:'main'}
  const draft={...project,path,draft:'<h1>编辑草稿</h1>',original}
  const diff={...project,path:'src/nested/page.html',diff:'git'}
  const neighbor={...project,path:'src-old/page.html'}
  const otherRepo={...project,root:'C:/fixtures/other',path}
  const historical={...diff,diff:'request'}
  r.editor={tabs:[draft,neighbor,otherRepo,historical],active:0}
  w.editor={tabs:[{...diff,diff:undefined}],active:0}
  const chat={...thread(),title:'独立会话',editor:{tabs:[diff],active:0}}
  w.chats=[chat]

  syncProjectEntry(w,project.root,'src','frontend')
  assert.equal(sessionEditor(w).documentPath,draft)
  assert.equal(draft.path,'frontend/nested/page.html')
  assert.equal(draft.draft,'<h1>编辑草稿</h1>')
  assert.deepEqual(draft.original,{...original,path:draft.path})
  assert.deepEqual(chat.editor.tabs,[{...project,path:draft.path,diff:'git'}])
  assert.equal(w.editor.tabs[0].path,draft.path)
  assert.equal(historical.path,'src/nested/page.html')
  assert.equal(neighbor.path,'src-old/page.html')
  assert.equal(otherRepo.path,path)
})

test('删除项目文件夹关闭无草稿的文件与 Git 差异标签并保留未保存内容',()=>{
  const w=seed(),project={name:'web',root:'/fixtures/web'}
  w.projects=[project]
  const r=createRequirement(w,'商品查询',w.projects)
  const deleted={...project,path:'src/page.html'}
  const diff={...deleted,diff:'git'}
  const draft={...project,path:'src/index.html',draft:'',original:{path:'src/index.html',text:'原文',base:'初始'}}
  const kept={...project,path:'src-legacy/page.html'}
  const otherRepo={...deleted,root:'/fixtures/other'}
  r.editor={tabs:[deleted,kept],active:1}
  w.chats=[{...thread(),title:'独立会话',editor:{tabs:[diff,draft,otherRepo],active:1}}]

  syncProjectEntry(w,project.root,'src')
  assert.equal(sessionEditor(w).documentPath,kept)
  assert.deepEqual(r.editor.tabs,[kept])
  assert.deepEqual(w.chats[0].editor,{tabs:[draft,otherRepo],active:0})
  assert.equal(draft.draft,'')
})

test('需求变更树按关联项目和路径聚合任务记录，保留独立工作区提交',()=>{
  const w=seed(),root='/fixtures/web',workspaceRoot='/worktrees/web',apiRoot='/fixtures/api'
  w.projects=[{name:'web',root},{name:'api',root:apiRoot}]
  const gitFlow={id:'requirement',mode:'worktree',merge:false,workspaces:[
    {projectId:'web',projectRoot:root,workspaceRoot,defaultBranch:'main',branch:'request-web',mode:'worktree'},
    {projectId:'api',projectRoot:apiRoot,workspaceRoot:apiRoot,defaultBranch:'main',branch:'main',mode:'default'}
  ]}
  const r=createRequirement(w,'商品查询',w.projects,gitFlow)
  assert.deepEqual(requestChangeTree(r),[])
  const a=newTask(r,'原页面','web',[],[]),b=newTask(r,'调整页面','web',[a.id],[])
  const path='src/page.ts',windowsPath='src\\page.ts',deletedPath='src/deleted.ts'
  const change=(root,path,status)=>({root,path,status,before:'',after:'code',base:'',head:'head'})
  a.changes=[{...change(workspaceRoot,windowsPath,'added'),commit:'commit'},change(workspaceRoot,path,'modified')]
  a.changeCommits=[{root:workspaceRoot,hash:'commit',paths:[path,deletedPath],at:'2026-01-01',message:'原页面'}]
  b.changes=[change(root,path,'modified'),change(apiRoot,path,'modified'),change('/outside','private.ts','added')]

  const tree=requestChangeTree(r)
  assert.deepEqual(tree.map(({root,changed})=>[root,changed]),[[workspaceRoot,2],[apiRoot,1]])
  const [src]=tree[0].children
  assert.equal(src.changed,2)
  const [deleted,page]=src.children
  assert.equal(deleted.path,deletedPath)
  assert.equal(deleted.change,undefined)
  assert.equal(deleted.history[0].commit.hash,'commit')
  assert.equal(page.path,path)
  const history=requestFileHistory(tree,workspaceRoot,windowsPath)
  assert.deepEqual(history.map(({task})=>task.id),[a.id,b.id])
  assert.deepEqual(history[0].snapshots,a.changes)
  assert.deepEqual(history[1].snapshots,[b.changes[0]])
  assert.deepEqual(requestFileHistory(tree,apiRoot,path).map(({task})=>task.id),[b.id])
  assert.deepEqual(requestFileHistory(tree,'/outside','private.ts'),[])
})
