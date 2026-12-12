import {useEffect,useRef,useState} from 'react'
import {FolderGit2,GitBranch,X} from 'lucide-react'
import {type Project} from '../platform/projects'
import type {Request,SoloChat} from '../domain/workflow.ts'
import {useApp} from './context'

export type Selection={bindChat?:SoloChat|Request,project?:Project,error?:string}

export function ProjectDialog({selection,finish}:{selection:Selection,finish:(name?:string,retry?:boolean)=>void}){
  const {w,projects,locked}=useApp()
  const {project:p,error,bindChat}=selection
  const connected=projects.find(x=>x.root===p?.root)
  const saved=w.projects?.find(x=>x.root===p?.root)??connected
  const [name,setName]=useState(saved?.name??p?.name.slice(0,80)??'')
  const dialog=useRef<HTMLDialogElement>(null)
  const conflict=!saved&&w.projects?.some(x=>x.root!==p?.root&&x.name.toLowerCase()===name.trim().toLowerCase())
  const problem=error||(p?.folder?'请选择 Git 项目根目录。':
    connected&&!bindChat?'项目已添加，可从项目文件树打开。':'')
  const title=bindChat?'关联 Git 项目':'添加本地项目'
  const cancel=()=>{if(!locked)finish()}
  useEffect(()=>{
    const d=dialog.current!
    d.showModal()
    d.querySelector<HTMLElement>('input:not([readonly]),.primary')?.focus()
    return ()=>d.close()
  },[])
  return <dialog ref={dialog} className="project-dialog" aria-label={title} onCancel={e=>{e.preventDefault();cancel()}}>
    <form onSubmit={e=>{e.preventDefault();if(!locked&&!problem&&name.trim()&&!conflict)finish(name.trim())}}>
      <div className="row"><h2>{title}</h2><button type="button" disabled={locked} title="关闭" aria-label="关闭" onClick={cancel}><X/></button></div>
      <div className="dialogBody">
        {p&&<div className="folder-summary">
          <FolderGit2 aria-hidden="true"/>
          <div><strong>{p.root}</strong>
            <div className="row"><GitBranch/>{p.branch} · {p.head.slice(0,8)||'暂无提交'}
              <span>{p.truncated?'已列出 ':''}{p.paths.length} 个文件</span></div>
          </div>
        </div>}
        {problem?<div role="alert" className="amber">{problem}</div>:p&&<>
          <label>项目显示名称<input className="input" maxLength={80} value={name} readOnly={!!saved} aria-invalid={!!conflict||!name.trim()} onChange={e=>setName(e.target.value)}/></label>
          {conflict?<p className="amber" role="alert">此名称已被其他项目使用，请换一个显示名称。</p>:!name.trim()?<p role="alert" className="amber">请填写项目显示名称。</p>:null}
          {p.truncated&&<p className="amber">文件较多，当前仅列出部分文件。</p>}
          {!p.paths.length&&<p className="amber">暂无可用文件。添加后可在文件树中刷新。</p>}
          <p className="project-note">保存时会核对文件版本并写入 Git 工作区。</p>
        </>}
      </div>
      <div className="row bottom">
        <button type="button" className={problem?'primary':'blue'} disabled={locked} onClick={()=>finish(undefined,true)}>选择其他目录</button>
        <button type="button" className="btn" disabled={locked} onClick={cancel}>取消</button>
        {!problem&&p&&<button className="primary" disabled={locked||!!conflict||!name.trim()}>{bindChat?'关联项目':'添加项目'}</button>}
      </div>
    </form>
  </dialog>
}

