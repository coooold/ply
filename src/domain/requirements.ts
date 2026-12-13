import {request,type GitFlow,type Request,type Workspace} from './workflow.ts'
import type {FlowDefinition} from './flowDefinition.ts'

export type Association={name:string,root?:string}

export function removeRequirement(w:Workspace,request:Request){
  const index=w.requests.indexOf(request)
  if(index<0)return
  w.requests.splice(index,1)
  if(index<w.active)w.active--
  else if(index===w.active)w.active=Math.max(0,Math.min(index,w.requests.length-1))
}
export type Plan={title:string,goal:string,criteria:string[],implementation:string,verification:string[]}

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

function uniqueTitle(w:Workspace,text:string,current?:Request){
  const base=Array.from(text.trim().split(/\r?\n/)[0]).slice(0,48).join('')
  let title=base
  for(let n=2;w.requests.some(r=>r!==current&&r.title===title);n++)title=base+'（'+n+'）'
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
  const r=request(title,names[0]??'',w.settings,brief,'',definition)
  r.projects=names
  if(flow){r.id=flow.id;r.gitFlow=flow}
  r.projectRoots=selection.map((p,i)=>flow?.workspaces[i].workspaceRoot??p.root!)
  r.primaryRoot=r.projectRoots[0]??undefined
  r.brief=brief
  r.needsPlan=true
  w.active=w.requests.push(r)-1
  w.chat=-1
  w.panel='需求与任务'
  return r
}

export function planPrompt(r:Request,content:string,context?:string){
  return '请根据以下需求拟定简体中文产品方案和技术方案。首个项目为主项目，说明其他项目的协作范围。列出具体、可验证的验收条件和测试步骤。只返回 JSON 对象，格式为 {"title":"简短标题","goal":"产品目标与用户场景","criteria":["验收条件"],"implementation":"实现思路与项目分工","verification":["验证步骤"]}。请结合关联项目的实际情况分析以下 JSON 中的需求资料。如果内容仅为登录页或无法判断需求，返回 {"error":"未获取需求正文"}。\n'+JSON.stringify({projects:r.projects,content,context:context||undefined})
}

export function parsePlan(reply:string):Plan{
  let p
  try{p=JSON.parse(reply.trim().replace(/^\x60{3}(?:json)?\s*/i,'').replace(/\s*\x60{3}$/,''))}
  catch{throw Error('Agent 未返回有效的方案格式。')}
  const text=(v:unknown)=>typeof v==='string'&&v.trim()&&!/^\s*待补充\s*$/m.test(v)
  const lines=(v:unknown)=>Array.isArray(v)&&v.length&&v.every(text)
  if(!text(p?.title)||!text(p.goal)||!text(p.implementation)||!lines(p.criteria)||!lines(p.verification))
    throw Error(p?.error?'未获取有效需求正文，请检查链接权限。':'Agent 返回的方案不完整。')
  return p
}

export function canFillPlans(r:Request){
  return r.needsPlan&&r.tasks.slice(0,2).every(t=>t.kind==='设计'&&t.rev===1&&t.phase==='设计'&&!t.draft&&!t.talk.pending)
}
export function fillPlans(w:Workspace,r:Request,p:Plan){
  if(r.paused||!canFillPlans(r))throw Error('需求已暂停或方案已被接管、修订，已保留现有内容。')
  const list=(lines:string[])=>lines.map(line=>'- '+line.trim()).join('\n')
  const title=uniqueTitle(w,p.title,r)
  const link=requirementLink(r.brief!)
  const source=link?'\n\n需求链接 · '+link.origin+link.pathname:''
  const scope=!r.projects?.length?'':'\n\n主项目 · '+r.projects![0]+(r.projects!.length>1?'\n关联项目 · '+r.projects!.slice(1).join('、'):'')
  r.title=title
  r.tasks[0].files[0].text='# '+title+source+scope+'\n\n## 产品目标\n'+p.goal.trim()+'\n\n## 验收条件\n'+list(p.criteria)
  r.tasks[1].files[0].text='# '+title+' · 技术方案'+source+scope+'\n\n## 实现思路\n'+p.implementation.trim()+'\n\n## 验证范围\n'+list(p.verification)
  delete r.needsPlan
  delete r.planError
  delete r.planSupplement
}
