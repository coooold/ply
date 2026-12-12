import {sameDocument} from './documents.ts'
import {requestFiles} from './explorer.ts'
import {requestPlanPath} from './planFiles.ts'
import {invalidate,type DocumentPath,type Request,type Source,type Task} from './workflow.ts'

export function planDocumentMatch(r:Request,task:Task,source:Source){
  const visible=requestFiles(r).find(file=>file.source===source)
  const paths=[
    requestPlanPath(r,source.path),visible,
    {name:task.project,root:task.copyFrom,path:source.path},
    {name:task.project,path:source.path},
    {name:'需求文档',path:source.path},
  ]
  return (doc:DocumentPath)=>paths.some(path=>path&&sameDocument(doc,path))
}

export function updatePlanDocument(r:Request,task:Task,source:Source,text:string){
  if(source.text===text)return
  const matches=planDocumentMatch(r,task,source)
  const copies=(r.documents??[]).filter(matches)
  const before=source.text
  invalidate(r,task)
  for(const file of new Set([source,...copies.map(copy=>copy.source)])){
    file.base=before
    file.text=text
  }
}
