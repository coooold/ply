import {useEffect,useMemo,useRef,useState} from 'react'
import {byScore,inScope,scopedProjects,searchFiles,searchNames,type SearchContent,type SearchFile,type SearchQuery} from '../domain/search'
import {ContentIndex,needsContent,type IndexRequest,type IndexReply,type Results} from '../domain/searchContent'
import {invoke} from '../platform/persistence'
import {useApp} from './context'

type Progress=Results&{options:SearchQuery,busy:boolean,failed:boolean}
type Batch={path:string,text:string}[]

// Only one batch in flight. Typing replaces the pending query and never restarts disk reads.
function startIndex(files:SearchFile[],publish:(progress:Progress)=>void){
  const pending=new Set(files)
  let options:SearchQuery,id=0,reading=false,searching=false,closed=false,failed=false
  const worker=location.protocol==='file:'?null:new Worker('./searchWorker.js')
  const local=worker?undefined:new ContentIndex()
  let ready:SearchContent[]|undefined
  let answered=-1
  function receive(reply:IndexReply){
    if(closed)return
    searching=false
    if(reply.id===id){
      answered=id
      publish({...reply.results,options,failed,busy:reading||!!ready||next()!==undefined})
    }
    pump()
  }
  if(worker){
    worker.onmessage=e=>receive(e.data)
    worker.onerror=()=>{
      closed=true
      publish({hits:[],total:0,failed:true,busy:false,options})
    }
  }
  function next(){
    for(const file of pending)if(inScope(file,options.scope))return file
  }
  async function read(first:SearchFile){
    const batch:SearchFile[]=[]
    const root=first.source?.project.root
    for(const file of pending){
      if(!inScope(file,options.scope)||file.source?.project.root!==root)continue
      batch.push(file)
      pending.delete(file)
      if(batch.length===64)break
    }
    const paths=batch.map(file=>file.document.path)
    const rows=root?await invoke<Batch>('search_project_files',{root,paths}):[]
    const contents=new Map(rows.map(row=>[row.path,row.text]))
    return batch.flatMap(({document,open,current,text})=>{
      const content=text??contents.get(document.path)
      return content===undefined?[]:[{document,open,current,text:content}]
    })
  }
  function pump(){
    if(closed||searching||!needsContent(options))return
    if(ready||answered!==id){
      const message:IndexRequest={id,options,files:ready}
      ready=undefined
      searching=true
      if(worker)worker.postMessage(message)
      else setTimeout(()=>{if(!closed)receive(local!.handle(message))},0)
      return
    }
    if(reading)return
    const first=next()
    if(!first)return
    reading=true
    read(first).catch(()=>{failed=true;return []}).then(rows=>{
      reading=false
      ready=rows
      pump()
    })
  }
  return {
    query(next:SearchQuery){id++;options=next;pump()},
    close(){closed=true;worker?.terminate()}
  }
}

export function useSearch(options:SearchQuery){
  const {w,projects}=useApp()
  const [expanded,setExpanded]=useState<typeof projects>()
  const [incomplete,setIncomplete]=useState(false)
  useEffect(()=>{
    let live=true
    const scoped=scopedProjects(w,projects)
    setExpanded(undefined)
    setIncomplete(false)
    if(scoped.some(p=>p.truncated)){
      Promise.all(scoped.map(async project=>{
        if(!project.truncated)return project
        const extra=await invoke<{paths:string[],truncated:boolean}>('search_project_paths',{root:project.root}).catch(()=>undefined)
        return {...project,...extra}
      })).then(list=>{
        if(live){setExpanded(list);setIncomplete(list.some(p=>p.truncated))}
      })
    }
    return ()=>{live=false}
  },[projects,w])
  const files=useMemo(()=>searchFiles(w,expanded??projects),[w,projects,expanded])
  const names=useMemo(()=>searchNames(w,files,options),[w,files,options])
  const index=useRef<ReturnType<typeof startIndex>>(null)
  const [progress,setProgress]=useState<Progress>()
  const needed=needsContent(options)&&files.length>0
  useEffect(()=>()=>{
    index.current?.close()
    index.current=null
  },[files])
  useEffect(()=>{
    if(!needed){index.current?.query(options);return}
    const timer=setTimeout(()=>{
      index.current??=startIndex(files,setProgress)
      index.current.query(options)
    },60)
    return ()=>clearTimeout(timer)
  },[options,files,needed])
  // Keep the previous page mounted while the worker expands the ranked result set.
  const expanding=progress&&progress.options.limit<options.limit&&
    progress.options.value===options.value&&progress.options.category===options.category&&progress.options.scope===options.scope
  const content=needed&&(progress?.options===options||expanding)?progress:undefined
  const hits=useMemo(()=>[...names.slice(0,options.limit),...content?.hits??[]].sort(byScore).slice(0,options.limit),[names,content,options.limit])
  return {files,hits,total:names.length+(content?.total??0),busy:needed&&(!content||!!expanding||content.busy),failed:content?.failed,incomplete}
}
