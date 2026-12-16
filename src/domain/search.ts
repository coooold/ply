import type {Pick,Project} from '../platform/projects'
import {explorerPath,requestFiles,sessionProjects} from './explorer.ts'
import {chatMessageEntries,label,visibleChatMessage,type DocumentPath,type Workspace} from './workflow.ts'
import {matchSearch,parseLocation} from './searchMatch.ts'
import {byScore,ContentIndex,inScope,projectKey} from './searchContent.ts'
import {requestPlanPath} from './planFiles.ts'
import {nodeReached} from './flowDefinition.ts'
import {EDITOR_THEMES} from './editorThemes.ts'

export const categories=['全部','类与类型','文件','符号','文本','需求与会话','操作'] as const
export type Category=typeof categories[number]
export type SearchQuery={category:Category,value:string,scope:string,caseSensitive?:boolean,wholeWord?:boolean,limit:number}
export type Hit={
  title:string,kind:string,score:number,ranges?:[number,number][],detail?:string,
  index?:number,id?:number,line?:number,character?:number,chat?:number,panel?:Workspace['panel'],
  node?:string,message?:number,comment?:string,
  settings?:'settings'|'schedule'|'codePrefs'|'chatPrefs'|'skillPrefs'|'mcpPrefs'|'lspPrefs'|'queue',
  action?:'newRequest'|'newChat',source?:Pick,document?:DocumentPath
}
export type SearchFile={document:DocumentPath,text?:string,source?:Pick,open?:boolean,current?:boolean}
export type SearchContent=Omit<SearchFile,'source'|'text'>&{text:string}

export {byScore,inScope,projectKey}
export const fileKey=(d:DocumentPath)=>projectKey(d)+'\0'+explorerPath(d.path)

export function scopedProjects(w:Workspace,projects:readonly Project[]){
  if(w.chat<0&&!w.requests[w.active])return projects
  const roots=new Set(sessionProjects(w).map(p=>p.root))
  return projects.filter(p=>roots.has(p.root))
}

export function searchFiles(w:Workspace,projects:readonly Project[]){
  const files=new Map<string,SearchFile>()
  const scope=sessionProjects(w)
  const r=w.chat<0?w.requests[w.active]:undefined
  const editor=(w.chats[w.chat]??r??w).editor
  // Match the editor's precedence: live drafts, local documents, then project files.
  function include(doc:DocumentPath,text?:string,source?:Pick){
    const path=explorerPath(doc.path)
    if(!path)return
    const key=fileKey(doc)
    if(files.has(key))return
    const document={name:doc.name,root:doc.root,path:source?.path??path}
    files.set(key,{document,text,source})
  }
  for(const tab of editor?.tabs??[]){
    if(!tab.diff&&tab.draft!==undefined&&(!tab.root||scope.some(p=>p.root===tab.root)))include(tab,tab.draft)
  }
  const docs=r?requestFiles(r):[]
  for(const doc of docs){
    const draft=doc.task?.draft?.[doc.index!]
    if(!doc.root||draft!==undefined||(r&&doc.task?.kind==='设计'&&requestPlanPath(r,doc.source.path)))
      include(doc,draft??doc.source.text)
  }
  for(const project of scopedProjects(w,projects)){
    for(const path of project.paths){
      const doc={name:project.name,root:project.root,path}
      include(doc,undefined,{project,path})
    }
  }
  for(const doc of docs)include(doc,doc.source.text)
  for(const [i,tab] of editor?.tabs.entries()??[]){
    const file=files.get(fileKey(tab))
    if(file){file.open=true;if(i===editor?.active)file.current=true}
  }
  return [...files.values()].sort((a,b)=>Number(!!b.current)-Number(!!a.current)||Number(!!b.open)-Number(!!a.open))
}

const views=[
  ['设置','settings','常规 preferences settings'],
  ['主工作目录','settings','存储位置'],
  ['Agent 与调度设置','schedule','最大并发数 默认模型 Codex Claude'],
  ['编辑器设置','codePrefs','字号 行号 自动换行 制表符 缩进 editor preferences'],
  ['编辑器主题','codePrefs',`${EDITOR_THEMES.map(theme=>theme.label).join(' ')} editor theme`],
  ['对话设置','chatPrefs','发送方式 消息字号'],
  ['Skill 管理 · 全局设置','skillPrefs','技能'],
  ['MCP 管理 · 全局设置','mcpPrefs','服务'],
  ['LSP 语言支持 · 全局设置','lspPrefs','语言服务器'],
  ['正在运行的 Agent','queue','运行队列 调度']
] as const

export function searchNames(w:Workspace,files:SearchFile[],options:SearchQuery){
  const {category,scope}=options
  const hits:Hit[]=[]
  const all=category==='全部'
  const value=options.value.trim()
  const slash=all&&value.startsWith('/')&&!value.slice(1).includes('/')
  const q=slash?value.slice(1).trim():value
  const location=parseLocation(q)
  function add(hit:Omit<Hit,'score'>,aliases=''){
    const match=matchSearch(q,hit.title,hit.kind+' · '+aliases.replaceAll(' ',' · '))
    if(match)hits.push({...hit,...match})
  }
  const historyPattern=q?new RegExp(q.replace(/\s+/g,' ').replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),'iu'):undefined
  function history(text:string,hit:Omit<Hit,'score'|'title'>){
    if(!historyPattern)return
    const content=text.replace(/\s+/g,' ').trim()
    const match=historyPattern.exec(content)
    if(!match)return
    const start=Math.max(0,match.index-28)
    const end=Math.min(content.length,Math.max(start+100,match.index+match[0].length))
    const prefix=start?'…':''
    const from=match.index-start+prefix.length
    hits.push({...hit,title:prefix+content.slice(start,end)+(end<content.length?'…':''),
      ranges:[[from,from+match[0].length]],score:content===match[0]?870:800})
  }
  if(!slash&&(category==='需求与会话'||(!scope&&all))){
    w.requests.forEach((r,index)=>{
      add({kind:'需求',title:r.title,index})
      r.tasks.forEach(t=>{
        const title=label(t)+' · '+r.title
        add({kind:'任务',title,id:t.id,index},t.project)
        if(!historyPattern)return
        t.talk.messages.forEach((entry,message)=>visibleChatMessage(entry,true)&&history(entry.text,{kind:'历史消息',index,id:t.id,message,detail:title+' · '+entry.from}))
        t.changeComments?.forEach(entry=>history(entry.text,{kind:'审查评论',index,id:t.id,comment:entry.id,
          detail:title+' · v'+entry.version+' · '+entry.path+':'+entry.line}))
      })
      if(historyPattern&&r.flow)for(const node of r.flow.definition.nodes){
        if(!nodeReached(r.flow,node.id))continue
        const channel=r.flow.sessions[node.id]
        if(channel)for(const {message:entry,index:message,visible} of chatMessageEntries(channel,true)){
          if(visible)history(entry.text,{kind:'历史消息',index,node:node.id,message,detail:node.title+' · '+r.title+' · '+entry.from})
        }
      }
    })
    w.chats.forEach((c,chat)=>{
      add({kind:'会话',title:c.title,chat})
      if(historyPattern)c.messages.forEach((entry,message)=>visibleChatMessage(entry)&&history(entry.text,{kind:'历史消息',chat,message,detail:c.title+' · '+entry.from}))
    })
  }
  if((all&&(!scope||slash))||category==='操作'){
    for(const panel of ['需求与任务','项目文件','收件箱'] as const)add({kind:'面板',title:panel,panel})
    for(const [title,settings,aliases] of views)add({kind:'视图',title,settings},aliases)
    add({kind:'操作',title:'新建需求',action:'newRequest'})
    add({kind:'操作',title:'新建会话',action:'newChat'})
  }
  if(!slash&&(all||category==='文件')){
    for(const file of files){
      if(!inScope(file,scope)||(!q&&all&&!file.open&&!scope))continue
      const {document,source}=file
      const path=explorerPath(document.path)
      const title=path.slice(path.lastIndexOf('/')+1)
      const match=matchSearch(location.query,title,path+' · '+document.name)
      if(!match)continue
      const recent=file.current?15:file.open?8:0
      const detail=[document.name,path.slice(0,path.lastIndexOf('/')+1)].filter(Boolean).join(' · ')
      hits.push({kind:source?'项目文件':'文件',document,source,title,detail,...match,score:match.score+recent,
        line:location.line,character:location.character})
    }
  }
  return hits.sort(byScore)
}

// Synchronous counterpart for callers with only in-memory documents.
export function search(w:Workspace,query:string,projects:readonly Project[]=[]){
  const files=searchFiles(w,projects)
  const options:SearchQuery={category:'全部',value:query,scope:'',limit:200}
  const index=new ContentIndex()
  for(const file of files)if(file.text!==undefined)index.add({...file,text:file.text})
  return [...searchNames(w,files,options),...index.find(options).hits].sort(byScore)
}
