import {attachmentIssue,type ChatAttachment,type TextAttachment} from '../domain/chatAttachments.ts'
import {useI18n,type I18n} from '../i18n/index.ts'
import {sameDocument} from '../domain/documents.ts'
import {requestPlanPath} from '../domain/planFiles.ts'
import {label,type DocumentPath,type Thread} from '../domain/workflow.ts'
import {targets,type Target} from '../domain/taskRuns.ts'
import {readFile} from '../platform/projects'
import {useApp,type Controller} from './context'

export function activeChatTarget({w,r,t}:Pick<Controller,'w'|'r'|'t'>):Target|undefined{
  const solo=w.chats[w.chat]
  if(solo)return {channel:solo,title:solo.title,solo}
  if(!r)return
  const flow=r.flow
  const node=flow?.definition.nodes.find(n=>n.id===r.activeNode)
  if(node&&flow){
    const channel=flow.sessions[node.id]
    return channel&&{channel,title:node.title,request:r,node:node.id}
  }
  if(t)return {channel:t.talk,title:label(t),request:r,task:t}
}

export function chatChannel(app:Pick<Controller,'w'|'r'|'t'>):Thread|undefined{
  return activeChatTarget(app)?.channel
}

export function editAttachments({w,edit,notify}:Pick<Controller,'w'|'edit'|'notify'>,channel:Thread,additions:ChatAttachment[],t:I18n['t']){
  if(!targets(w).some(target=>target.channel===channel))return
  const byId=new Map((channel.attachments??[]).map(item=>[item.id,item]))
  for(const item of additions)byId.set(item.id,item)
  const next=[...byId.values()]
  const issue=attachmentIssue(next)
  if(issue)return notify(t(issue))
  edit(()=>{channel.attachments=next})
}

export function useChatAttachments(){
  const app=useApp()
  const {t}=useI18n()
  const {r,files,tabs,notify,documentPath}=app
  const channel=chatChannel(app)
  function add(attachments:Omit<TextAttachment,'id'>[]){
    if(channel)editAttachments(app,channel,attachments.map(attachment=>({...attachment,id:crypto.randomUUID()})),t)
  }
  async function attachFile(doc:DocumentPath){
    if(!channel)return
    const tab=tabs.find(tab=>!tab.diff&&sameDocument(tab,doc))
    const cached=files.find(file=>sameDocument(file,doc))
    const plan=r&&cached?.task?.kind==='设计'&&requestPlanPath(r,cached.source.path)
    try{
      const text=tab?.draft??(doc.root&&!plan?(await readFile(doc.root,doc.path)).text:cached?.source.text)
      if(text===undefined)throw Error(t('chat.attachmentUnavailable'))
      editAttachments(app,channel,[{kind:'file',id:crypto.randomUUID(),name:doc.path.split(/[\\/]/).at(-1)!,
        path:doc.path,project:doc.name,text}],t)
    }catch(error){
      notify(t('chat.cannotAttach',{name:doc.path,error:error instanceof Error?error.message:String(error)}))
    }
  }
  return {channel,add,attachFile,documentPath}
}
