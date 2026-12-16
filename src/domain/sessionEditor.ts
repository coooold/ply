import {sameDocument} from './documents.ts'
import {explorerPath,requestFiles,sessionProjects} from './explorer.ts'
import type {FlowNode} from './flowDefinition.ts'
import {planDocument,requestReviewReportPath} from './planFiles.ts'
import {openTask,waiting,type EditorTarget,type EditorState,type EditorTab,type Request,type Task,type Workspace} from './workflow.ts'

type RequestFiles=ReturnType<typeof requestFiles>

function planFile(files:RequestFiles,path:string){
  return files.find(file=>file.task?.kind==='设计'&&explorerPath(file.source.path)===explorerPath(path))
}

function nodeDocument(r:Request,node:FlowNode,files?:RequestFiles){
  if(node.document)return planFile(files??requestFiles(r),node.document)
  if(node.id==='review')return requestReviewReportPath(r)
}

function initialEditor(r:Request,files:RequestFiles):EditorState{
  const editor:EditorState={tabs:[],active:0}
  const node=r.flow?.definition.nodes.find(n=>n.id===r.activeNode)
  if(node){
    const file=nodeDocument(r,node,files)
    if(file)selectDocument(editor,file)
    return editor
  }
  const task=r.tasks.find(t=>t.id===r.selected)
  for(const index of task?.tabs??[]){
    const file=files.find(f=>f.task===task&&f.index===index)
    if(!file)continue
    const {name,root,path,source}=file
    const draft=task?.draft?.[index]
    editor.tabs.push({name,root,path,...(draft!==undefined&&draft!==source.text?{draft,original:{...source,path}}:{})})
    if(task?.view===index)editor.active=editor.tabs.length-1
  }
  return editor
}

export function selectNodeDocument(r:Request,node:FlowNode){
  const file=nodeDocument(r,node)
  if(file)selectDocument(r.editor??={tabs:[],active:0},file)
}

export function canOpenTaskSession(r:Request,task:Task){
  return task.kind!=='开发'||!waiting(r,task).length
}

export function openTaskSession(w:Workspace,index:number,task:Task){
  const r=w.requests[index]
  if(!r?.tasks.includes(task)||!canOpenTaskSession(r,task))return false
  openTask(w,index,task)
  if(task.kind==='设计'){
    const plan=requestFiles(r).find(file=>file.task===task&&planDocument(file.source.path))
    if(plan)selectDocument(r.editor??={tabs:[],active:0},plan)
  }
  return true
}

function recoverDraft(r:Request,origin:string,tab:EditorTab,draft:string):EditorTab{
  const name='需求文档'
  const prefix='旧版会话草稿/'+origin+'/'
  const originalPath=explorerPath(tab.path)
  const documents=r.documents??=[]
  let path=prefix+originalPath
  for(let n=2;documents.some(doc=>sameDocument(doc,{name,path}));n++)path=prefix+n+'/'+originalPath
  documents.push({name,path,source:{path,text:draft,base:tab.original?.text??draft}})
  return {name,path}
}

export function migrateRequestEditors(w:Workspace){
  let changed=false
  for(const r of w.requests){
    for(const task of r.tasks){
      if(task.kind!=='设计'||!task.files.some(file=>planDocument(file.path)))continue
      if(task.draft||task.talk.pending){
        delete task.draft
        delete task.talk.pending
        changed=true
      }
    }
    const sessions=[
      ...r.tasks.map(task=>({channel:task.talk,name:'任务 T'+task.id,selected:!r.activeNode&&r.selected===task.id})),
      ...Object.entries(r.flow?.sessions??{}).map(([id,channel])=>({channel,name:'流程 '+id,selected:r.activeNode===id}))
    ].filter(({channel})=>channel.editor)
    if(!r.editor&&!sessions.length)continue

    const files=requestFiles(r)
    let migrated=!!sessions.length
    function remap(tab:EditorTab){
      const file=!tab.root&&planFile(files,tab.path)
      if(!file||sameDocument(file,tab)||!['需求文档',file.name,file.task?.project].includes(tab.name))return
      const {name,root,path}=file
      Object.assign(tab,{name,root,path})
      if(tab.original)tab.original.path=path
      migrated=true
    }

    const preferred=sessions.find(session=>session.selected)
    const current=r.editor??preferred?.channel.editor??initialEditor(r,files)
    const editor:EditorState={tabs:[],active:0}
    function merge(source:EditorState,origin:string){
      for(const [index,tab] of source.tabs.entries()){
        remap(tab)
        if(tab.draft!==undefined&&files.some(f=>f.task?.kind==='设计'&&planDocument(f.source.path)&&sameDocument(f,tab))){
          delete tab.draft
          delete tab.original
          migrated=true
        }
        const existing=editor.tabs.find(open=>sameTab(open,tab))
        const active=source===current&&index===source.active
        if(!existing){
          editor.tabs.push(tab)
        }else{
          migrated=true
          if(tab.draft!==undefined){
            if(existing.draft===undefined||active){
              if(existing.draft!==undefined&&existing.draft!==tab.draft)editor.tabs.push(recoverDraft(r,origin,existing,existing.draft))
              existing.draft=tab.draft
              existing.original=tab.original
            }else if(existing.draft!==tab.draft){
              editor.tabs.push(recoverDraft(r,origin,tab,tab.draft))
            }
          }
        }
        if(active)editor.active=editor.tabs.indexOf(existing??tab)
      }
    }
    merge(current,preferred?.name??'需求')
    for(const {channel,name} of sessions){
      if(channel.editor!==current)merge(channel.editor!,name)
      delete channel.editor
    }
    if(migrated){
      r.editor=editor
      changed=true
    }
  }
  return changed
}

export function sessionEditor(w:Workspace){
  const r=w.chat<0?w.requests[w.active]:undefined
  const files=r?requestFiles(r):[]
  const scope=sessionProjects(w)
  const owner=w.chats[w.chat]??r??w
  const editor=owner.editor??=(r?initialEditor(r,files):{tabs:[],active:0})
  // Keep open buffers when a project is detached so reattaching it restores the tabs.
  const tabs=editor.tabs.filter(tab=>tab.root?scope.some(p=>p.root===tab.root):files.some(f=>sameDocument(f,tab)))
  const current=editor.tabs[editor.active]
  const documentPath=tabs.includes(current)?current:tabs[0]??null
  return {editor,documentPath,tabs,files,scope}
}

export function sameTab(a:EditorTarget,b:EditorTarget){
  return a.diff===b.diff&&sameDocument(a,b)
}

export function selectDocument(editor:EditorState,doc:EditorTarget){
  let index=editor.tabs.findIndex(tab=>sameTab(tab,doc))
  if(index<0)index=editor.tabs.push({name:doc.name,root:doc.root,path:doc.path,...(doc.diff?{diff:doc.diff}:{})})-1
  editor.active=index
  return editor.tabs[index]
}

export function closeDocument(editor:EditorState,tab:EditorTab){
  const index=editor.tabs.indexOf(tab)
  if(index===-1)return
  editor.tabs.splice(index,1)
  if(index<editor.active)editor.active--
  editor.active=Math.max(0,Math.min(editor.active,editor.tabs.length-1))
}

// Reconcile all open editors after a successful project file operation.
export function syncProjectEntry(w:Workspace,root:string,path:string,nextPath?:string){
  const entry=explorerPath(path)
  const next=nextPath===undefined?undefined:explorerPath(nextPath)
  for(const {editor} of [w,...w.requests,...w.chats]){
    if(!editor)continue
    for(const tab of [...editor.tabs]){
      if(tab.root!==root||tab.diff==='request')continue
      const current=explorerPath(tab.path)
      if(current!==entry&&!current.startsWith(entry+'/'))continue
      if(next!==undefined){
        tab.path=next+current.slice(entry.length)
        if(tab.original)tab.original={...tab.original,path:tab.path}
      }else if(tab.draft===undefined){
        closeDocument(editor,tab)
      }
    }
  }
}
