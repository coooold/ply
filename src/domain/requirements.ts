import {request,type GitFlow,type Request,type Workspace} from './workflow.ts'
import type {FlowDefinition} from './flowDefinition.ts'
import {selectNode} from './requestFlow.ts'
import {conversationOptions} from './agents.ts'

export type Association={name:string,root?:string}

export function removeRequirement(w:Workspace,request:Request){
  const index=w.requests.indexOf(request)
  if(index<0)return
  w.requests.splice(index,1)
  if(index<w.active)w.active--
  else if(index===w.active)w.active=Math.max(0,Math.min(index,w.requests.length-1))
}

export function requirementLink(brief:string){
  if(!/^https?:\/\//i.test(brief)){
    if(/^[a-z][\w+.-]*:\/\//i.test(brief))throw Error('需求链接仅支持 HTTP 或 HTTPS。')
    return
  }
  try{
    const url=new URL(brief)
    if(url.username||url.password||/\s/.test(brief))throw Error()
    return url
  }catch{throw Error('请输入完整的需求链接，或用一句话描述需求。')}
}

function uniqueTitle(w:Workspace,text:string){
  const base=Array.from(text.trim().split(/\r?\n/)[0]).slice(0,48).join('')
  let title=base
  for(let n=2;w.requests.some(r=>r.title===title);n++)title=base+'（'+n+'）'
  return title
}

export function availableProjects(w:Workspace){
  return (w.projects??[]).filter(p=>p.root&&!p.folder).map(({root,name})=>({root,name}))
}

export function createRequirement(w:Workspace,input:string,selection:Association[],flow?:GitFlow,definition?:FlowDefinition){
  const brief=input.trim()
  if(!brief||brief.length>3000)throw Error('请填写 3000 字以内的需求内容或链接。')
  const link=requirementLink(brief)
  if(selection.some(p=>!p.name.trim()))throw Error('请填写项目名称。')
  if(selection.some(p=>!p.root||!availableProjects(w).some(x=>x.root===p.root&&x.name===p.name)))
    throw Error('请先添加本地 Git 仓库，再选择关联项目。')
  if(new Set(selection.map(p=>p.root)).size!==selection.length)throw Error('请勿重复关联同一个项目。')
  if(flow&&(flow.workspaces.length!==selection.length||selection.some((p,i)=>p.root!==flow.workspaces[i].projectRoot)))
    throw Error('Git 工作区与所选项目不匹配。')
  const names=selection.map(p=>p.name.trim())
  if(new Set(names).size!==names.length)throw Error('请为不同的项目使用不同的名称。')
  const title=uniqueTitle(w,link?link.hostname+' · '+(link.pathname.split('/').filter(Boolean).at(-1)||'链接需求'):brief)
  const r=request(title,names[0]??'',w.settings,'','',definition)
  r.projects=names
  if(flow){r.id=flow.id;r.gitFlow=flow}
  r.projectRoots=selection.map((p,i)=>flow?.workspaces[i].workspaceRoot??p.root!)
  r.primaryRoot=r.projectRoots[0]??undefined
  r.brief=brief
  w.requests.push(r)
  const channel=selectNode(w,r,r.flow!.current!)
  channel.queue=[{id:crypto.randomUUID(),at:Date.now(),text:brief,options:conversationOptions(channel)}]
  return r
}
