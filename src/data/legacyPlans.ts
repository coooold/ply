import type {Source,Workspace} from '../domain/workflow.ts'
import {planRequestId} from '../domain/planFiles.ts'
import {requestThreads} from '../domain/directories.ts'

// Old versions stored a copy in SQLite but edited the Git file directly.
// Only recognize the two generated files, never arbitrary project documents.
export async function importLegacyPlans(w:Workspace,read:(root:string,path:string)=>Promise<Source|null>){
  let changed=false
  const ids=new Set<string>()
  for(const request of w.requests){
    let originalId:string|undefined
    let preserveOriginal=false
    for(const task of request.tasks.slice(0,2)){
      if(task.kind!=='设计'||!task.root||task.files.length!==1)continue
      const source=task.files[0],root=task.root,oldPath=source.path
      const id=planRequestId(oldPath)
      if(!id)continue
      originalId??=id
      request.primaryRoot??=root
      const path=oldPath.split(/[\\/]/).at(-1)!.toLowerCase()
      const tabs=[request,...requestThreads(request)].flatMap(t=>t.editor?.tabs??[]).filter(t=>t.root===root&&t.path===oldPath)
      const disk=await read(root,oldPath).catch(()=>undefined)
      if(!disk){
        task.talk.messages.push({from:'系统',text:'无法读取原方案文件，已恢复工作区快照。原文件保留在 '+root+' / '+oldPath})
      }else if(disk.text!==source.text){
        // A disk edit must never inherit an existing review, or replace the base of a draft.
        if(task.phase==='设计'&&!task.draft&&!task.talk.pending&&!tabs.some(t=>t.draft!==undefined)){
          source.base=source.text
          source.text=disk.text
        }else{
          preserveOriginal=true
          const copy='旧版磁盘副本/'+oldPath.split('/').slice(-2).join('/')
          request.documents??=[]
          request.documents.push({name:'需求文档',path:copy,source:{path:copy,text:disk.text,base:source.text}})
          task.talk.messages.push({from:'系统',text:'旧版方案文件有不同内容，已单独保存在需求文档的 '+copy})
        }
      }
      delete task.root
      delete source.head
      delete source.branch
      source.path=path
      for(const tab of tabs){
        delete tab.root
        tab.name='需求文档'
        tab.path=path
        if(tab.original)tab.original.path=path
      }
      changed=true
    }
    const candidate=request.id??originalId??request.gitFlow?.id
    const id=candidate&&!ids.has(candidate)&&!(preserveOriginal&&originalId===candidate)?candidate:crypto.randomUUID()
    ids.add(id)
    if(request.id!==id){
      request.id=id
      changed=true
    }
  }
  return changed
}
