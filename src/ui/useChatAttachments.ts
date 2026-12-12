import {attachmentError,type ChatAttachment,type TextAttachment} from '../domain/chatAttachments.ts'
import {sameDocument} from '../domain/documents.ts'
import {requestPlanPath} from '../domain/planFiles.ts'
import type {DocumentPath,Thread} from '../domain/workflow.ts'
import {readFile} from '../platform/projects'
import {useApp,type Controller} from './context'

export function chatChannel({w,r,t}:Pick<Controller,'w'|'r'|'t'>):Thread|undefined{
  const solo=w.chats[w.chat]
  const node=r?.activeNode&&r.flow?.definition.nodes.find(n=>n.id===r.activeNode)
  return solo||(node?r.flow!.sessions[node.id]:t?.talk)
}

export function editAttachments({edit,notify}:Pick<Controller,'edit'|'notify'>,channel:Thread,additions:ChatAttachment[]){
  const byId=new Map((channel.attachments??[]).map(item=>[item.id,item]))
  for(const item of additions)byId.set(item.id,item)
  const next=[...byId.values()]
  const error=attachmentError(next)
  if(error)return notify(error)
  edit(()=>{channel.attachments=next})
}

export function useChatAttachments(){
  const app=useApp()
  const {r,files,tabs,notify,documentPath}=app
  const channel=chatChannel(app)
  function add(attachments:Omit<TextAttachment,'id'>[]){
    if(channel)editAttachments(app,channel,attachments.map(attachment=>({...attachment,id:crypto.randomUUID()})))
  }
  async function attachFile(doc:DocumentPath){
    if(!channel)return
    const tab=tabs.find(tab=>!tab.diff&&sameDocument(tab,doc))
    const cached=files.find(file=>sameDocument(file,doc))
    const plan=r&&cached?.task?.kind==='设计'&&requestPlanPath(r,cached.source.path)
    try{
      const text=tab?.draft??(doc.root&&!plan?(await readFile(doc.root,doc.path)).text:cached?.source.text)
      if(text===undefined)throw Error('文件内容不可用')
      editAttachments(app,channel,[{kind:'file',id:crypto.randomUUID(),name:doc.path.split(/[\\/]/).at(-1)!,
        path:doc.path,project:doc.name,text}])
    }catch(error){notify('无法添加 '+doc.path+' · '+String(error))}
  }
  return {channel,add,attachFile,documentPath}
}
