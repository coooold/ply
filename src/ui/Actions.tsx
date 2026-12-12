import {useEffect,useRef,useState} from 'react'
import {X} from 'lucide-react'
import {requestScope} from '../domain/directories.ts'
import {movePlanTask} from '../domain/planTree.ts'
import {label,newTask,openTask,type Agent} from '../domain/workflow.ts'
import {useApp,type Action} from './context'

export function Actions({request:r,placement}:Action){
  const {w,edit,modal,locked}=useApp()
  const ref=useRef<HTMLDialogElement>(null)
  const nameInput=useRef<HTMLInputElement>(null)
  const [text,setText]=useState('')
  const [deps,setDeps]=useState<number[]>([])
  const [agent,setAgent]=useState<Agent>(r.talk.agent)
  const scope=requestScope(r)
  const [project,setProject]=useState(placement?.target.scopedProject?placement.target.project:'')
  const close=()=>{if(!locked)modal(null)}

  useEffect(()=>{
    const dialog=ref.current!
    dialog.showModal()
    nameInput.current?.focus()
    return ()=>dialog.close()
  },[])

  function submit(){
    const name=text.trim()
    if(!name||locked)return
    if(edit(()=>{
      const task=newTask(r,name,project||placement?.target.project||scope[0]?.name||'',deps,[])
      if(project)task.scopedProject=true
      if(placement)movePlanTask(r,task,placement.target,placement.position)
      if(task.talk.agent!==agent)delete task.talk.model
      task.talk.agent=agent
      openTask(w,w.requests.indexOf(r),task)
    }))close()
  }

  return <dialog ref={ref} className="requestDialog" aria-label="新建任务" onCancel={e=>{e.preventDefault();close()}}>
    <form onSubmit={e=>{e.preventDefault();submit()}}>
      <div className="row"><h2>新建任务</h2><button type="button" title="关闭" aria-label="关闭" disabled={locked} onClick={close}><X/></button></div>
      <div className="dialogBody">
        <fieldset className="fields" disabled={locked}>
          {placement&&<p className="note">{placement.position==='inside'?'上级任务':'插入位置'} · {label(placement.target)}{placement.position==='after'?' 下方':''}</p>}
          <label>任务名称<input ref={nameInput} className="input" maxLength={100} required value={text} onChange={e=>setText(e.target.value)}/></label>
          <p className="note" title={scope.map(project=>project.root??project.name).join('\n')}>
            {scope.length?'继承需求项目 · '+scope.map(project=>project.name).join('、'):'当前需求尚未关联项目'}
          </p>
          {scope.length>1&&<fieldset><legend>执行范围</legend>
            {['',...scope.map(p=>p.name)].map(name=><label key={name} className="option">
              <input type="radio" name="project" checked={project===name} onChange={()=>setProject(name)}/>{name||'全部关联项目'}
            </label>)}
          </fieldset>}
          <label>执行者<select className="input" value={agent} onChange={e=>setAgent(e.target.value as Agent)}><option>Codex</option><option>Claude</option></select></label>
          {r.tasks.length>0&&<fieldset>
            <legend>前置任务 <small>（可选）</small></legend>
            {r.tasks.map(task=><label key={task.id} className="option">
              <input type="checkbox" checked={deps.includes(task.id)} onChange={e=>{
                const {checked}=e.target
                setDeps(prev=>checked?[...prev,task.id]:prev.filter(id=>id!==task.id))
              }}/>
              {label(task)}<small>{task.phase}</small>
            </label>)}
          </fieldset>}
        </fieldset>
      </div>
      <div className="row bottom">
        <button type="button" className="btn" disabled={locked} onClick={close}>取消</button>
        <button className="primary" disabled={locked||!text.trim()}>创建任务</button>
      </div>
    </form>
  </dialog>
}
