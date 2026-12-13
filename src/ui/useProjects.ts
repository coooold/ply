import {useEffect,useEffectEvent,useRef,useState} from 'react'
import {requestScope} from '../domain/directories.ts'
import type {Workspace} from '../domain/workflow.ts'
import {listProject,type Project} from '../platform/projects'

export function useProjects(w:Workspace){
  const [projects,setProjects]=useState<Project[]>([])
  const loading=useRef(new Map<string,Promise<void>>())
  const request=w.requests[w.active],chat=w.chats[w.chat]
  const scope=chat?chat.projects??[]:request?requestScope(request):w.projects??[]
  const catalog=w.projects??[]
  const folders=new Set(catalog.filter(project=>project.folder).map(project=>project.root))
  const roots=[...new Set([...scope,...catalog].flatMap(project=>
    project.root&&!folders.has(project.root)?[project.root]:[]
  ))]

  function remember(project:Project){
    loading.current.delete(project.root)
    setProjects(prev=>[project,...prev.filter(p=>p.root!==project.root)])
  }

  function load(root:string,force=false):Promise<void>{
    const pending=loading.current.get(root)
    if(pending)return force?pending.catch(()=>{}).then(()=>load(root,true)):pending
    if(folders.has(root))return Promise.reject(Error('请选择 Git 项目根目录'))
    if(!force&&projects.some(p=>p.root===root))return Promise.resolve()
    const saved=catalog.find(p=>p.root===root)
    const operation=listProject(root).then(project=>{
      if(loading.current.get(root)!==operation)return
      remember({...project,name:saved?.name??scope.find(p=>p.root===root)?.name??project.name})
    }).catch(error=>{
      if(loading.current.get(root)===operation)setProjects(prev=>prev.filter(project=>project.root!==root))
      throw error
    }).finally(()=>{
      if(loading.current.get(root)===operation)loading.current.delete(root)
    })
    loading.current.set(root,operation)
    return operation
  }

  const restore=useEffectEvent(()=>{
    for(const root of roots)void load(root).catch(()=>{})
  })
  useEffect(()=>{
    restore()
  },[request,chat,JSON.stringify(roots)])

  function forget(removed:string[]){
    for(const root of removed)loading.current.delete(root)
    setProjects(prev=>prev.filter(project=>!removed.includes(project.root)))
  }
  return {projects,remember,load,forget}
}
