import {useEffect,useRef,useState} from 'react'
import {X} from 'lucide-react'
import {addPlanTask} from '../application/addPlanTask.ts'
import type {Agent} from '../domain/workflow.ts'
import {useApp,type Action} from './context'

export function Actions({request:r,placement}:Action){
  const {w,edit,modal,locked}=useApp()
  const ref=useRef<HTMLDialogElement>(null)
  const nameInput=useRef<HTMLInputElement>(null)
  const [text,setText]=useState('')
  const [agent,setAgent]=useState<Agent>(r.talk.agent)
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
    if(edit(()=>addPlanTask(w,r,name,agent,placement)))close()
  }

  return <dialog ref={ref} className="requestDialog" aria-label="新建任务" onCancel={e=>{e.preventDefault();close()}}>
    <form onSubmit={e=>{e.preventDefault();submit()}}>
      <div className="row"><h2>新建任务</h2><button type="button" title="关闭" aria-label="关闭" disabled={locked} onClick={close}><X/></button></div>
      <div className="dialogBody">
        <fieldset className="fields" disabled={locked}>
          <label>任务名称<input ref={nameInput} className="input" maxLength={100} required value={text} onChange={e=>setText(e.target.value)}/></label>
          <label>执行者<select className="input" value={agent} onChange={e=>setAgent(e.target.value as Agent)}><option>Codex</option><option>Claude</option></select></label>
        </fieldset>
      </div>
      <div className="row bottom">
        <button type="button" className="btn" disabled={locked} onClick={close}>取消</button>
        <button className="primary" disabled={locked||!text.trim()}>创建任务</button>
      </div>
    </form>
  </dialog>
}
