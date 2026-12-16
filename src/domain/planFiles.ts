import type {DocumentPath,Request} from './workflow.ts'

export const planFiles={product:'product.md',technical:'technical.md'} as const
export type PlanDocument=keyof typeof planFiles

export function incompletePlan(markdown:string){
  return !markdown.trim()||/^\s*待补充\s*$/m.test(markdown)
}

const directory='.ply/requirements'
const uuid='[\\da-f]{8}-(?:[\\da-f]{4}-){3}[\\da-f]{12}'
const idPattern=new RegExp('^'+uuid+'$','i')
const pathPattern=new RegExp('^\\.ply2?/requirements/('+uuid+')/(product|technical)\\.md$','i')
const normalized=(path:string)=>path.replaceAll('\\','/').replace(/^\.\//,'')

export function requestHandoffPath(r:Request){
  const root=r.primaryRoot??r.projectRoots?.[0]
  if(root&&r.id&&idPattern.test(r.id))return {root,path:directory+'/'+r.id+'/handoff.json'}
}

export function requestReviewReportPath(r:Request){
  const plan=requestPlanPath(r,planFiles.technical)
  if(plan?.root)return {name:plan.name,root:plan.root,path:plan.path.slice(0,-planFiles.technical.length)+'review.html'}
}

export function isRequestHandoffFile(path:string){
  const suffix='/handoff.json'
  return path.endsWith(suffix)&&!!planDirectoryName(path.slice(0,-suffix.length))
}

export function planDirectoryName(path:string){
  const id=/^\.ply2?\/requirements\/([^/]+)$/.exec(path)?.[1]
  if(id&&idPattern.test(id))return id
}

export function planRequestId(path:string){
  return pathPattern.exec(normalized(path))?.[1]
}

export function planDocument(path:string):PlanDocument|undefined{
  const relative=normalized(path)
  if(relative===planFiles.product)return 'product'
  if(relative===planFiles.technical)return 'technical'
  return pathPattern.exec(relative)?.[2].toLowerCase() as PlanDocument|undefined
}

export function requestPlanPath(r:Request,path:string):DocumentPath|undefined{
  const root=r.primaryRoot??r.projectRoots?.[0]
  const document=planDocument(path)
  const owner=planRequestId(path)
  if(!root||!document||!r.id||!idPattern.test(r.id)||(owner&&owner!==r.id))return
  const name=r.projects?.[0]??r.tasks.find(task=>task.kind==='设计')?.project??''
  return {name,root,path:directory+'/'+r.id+'/'+planFiles[document]}
}

export function requestPlanFile(r:Request,document:PlanDocument){
  for(const task of r.tasks){
    if(task.kind!=='设计')continue
    const index=task.files.findIndex(source=>{
      const owner=planRequestId(source.path)
      return planDocument(source.path)===document&&(!owner||owner===r.id)
    })
    if(index>=0)return {task,index,source:task.files[index]}
  }
}

export function savedPlan(r:Request,document:PlanDocument){
  const file=requestPlanFile(r,document)
  if(!file||incompletePlan(file.source.text))return
  const {task,source}=file
  return {document,label:task.name,path:requestPlanPath(r,source.path)?.path??source.path,version:task.rev,text:source.text}
}

export function requestPlanReferences(r:Request){
  const plans=(['product','technical'] as const).flatMap(document=>{
    const file=requestPlanFile(r,document)
    const location=file&&requestPlanPath(r,file.source.path)
    return location?[{document,project:location.name,path:location.path}]:[]
  })
  return plans.length?plans:undefined
}

export function submittedPlan(r:Request,document:PlanDocument){
  const flow=r.flow
  if(!flow)return !!savedPlan(r,document)
  const index=flow.definition.nodes.findIndex(node=>node.document&&planDocument(node.document)===document)
  if(index<0)return !!savedPlan(r,document)
  const node=flow.definition.nodes[index]
  return Object.hasOwn(flow.results,node.id)||flow.current===null||
    flow.definition.nodes.findIndex(node=>node.id===flow.current)>index
}

export function withRequestPlanPaths(r:Request,prompt:string){
  const plans=requestPlanReferences(r)
  const report=requestReviewReportPath(r)
  return [
    report&&'CR 报告路径：'+report.root+'/'+report.path,
    plans&&'已关联方案：'+JSON.stringify(plans),
    prompt
  ].filter(Boolean).join('\n')
}
