import {availableProjects} from './requirements.ts'
import type {ChatMessage,SoloChat,Workspace} from './workflow.ts'

type Reply=Pick<ChatMessage,'text'|'suggestedProjects'>

function action(text:string){
  const raw=text.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i,'$1')
  if(!raw.startsWith('{'))return
  try{return JSON.parse(raw)}catch{return}
}

function linkOptions(w:Workspace,chat:SoloChat){
  return availableProjects(w).filter(p=>!chat.projects?.some(link=>link.root===p.root))
}

// A lookup is scoped to this turn. Only the app resolves project numbers to saved paths.
export async function discussProjects(w:Workspace,chat:SoloChat,message:string,
  ask:(prompt:string)=>Promise<string>,lookup:<T>(fn:()=>Promise<T>)=>Promise<T>):Promise<Reply>{
  if(!linkOptions(w,chat).length)return {text:await ask(message)}
  const text=await ask('这是独立会话，普通讨论直接回答。需要查找或关联已有项目时，单独返回 JSON {"ply2":"list_projects"} 查询工作区。\n'+message)
  if(action(text)?.ply2!=='list_projects')return {text}
  const projects=await lookup(async()=>linkOptions(w,chat))
  const catalog=projects.map(({name,root},i)=>({id:i+1,name,root}))
  const answer=await ask([
    'list_projects 查询结果（尚未关联的项目）'+JSON.stringify(catalog),
    '结合下方消息回答。若需要项目，单独返回 JSON {"ply2":"link_projects","ids":[1],"text":"说明关联原因"}，用查询结果中的编号。用户可点击候选项目完成关联。同名时说明区别。没有匹配或无需关联时直接回复。',
    message
  ].join('\n'))
  const result=action(answer)
  if(result?.ply2!=='link_projects')return {text:answer}
  const ids=new Set(Array.isArray(result.ids)?result.ids:[])
  const selected=projects.filter((_,index)=>ids.has(index+1))
  if(!selected.length||selected.length!==ids.size)return {text:'未找到匹配的已有项目。可以补充项目名称或路径。'}
  return {text:typeof result.text==='string'&&result.text.trim()?result.text:'可以关联以下项目继续讨论。',suggestedProjects:selected}
}
