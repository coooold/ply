import {useEffect,useRef,useState} from 'react'
import type {EditorTheme} from '../domain/workflow.ts'
import {NewRequest} from './NewRequest'
import {X} from 'lucide-react'
import {useApp,type Modal} from './context'
import {Settings,Queue} from './Settings'
import {GlobalSearch} from './GlobalSearch'

type DialogKind=Exclude<Modal,import('./context').Action>
type DialogProps={kind:DialogKind,previewEditorTheme:(theme:EditorTheme)=>void}
export function Dialogs({kind,previewEditorTheme}:DialogProps){
  if(kind==='newRequest')return <NewRequest/>
  if(kind==='search')return <GlobalSearch/>
  return <ToolsDialog kind={kind} previewEditorTheme={previewEditorTheme}/>
}
function ToolsDialog({kind,previewEditorTheme}:DialogProps&{kind:Exclude<DialogKind,'newRequest'|'search'>}){
  const {modal}=useApp()
  const [saving,setSaving]=useState(false)
  const ref=useRef<HTMLDialogElement>(null)
  const close=()=>modal(null)
  useEffect(()=>{const d=ref.current!;d.showModal();d.querySelector<HTMLElement>('input,textarea')?.focus();return ()=>d.close()},[])
  const queue=kind==='queue'
  const title=queue?'Agent 调度':'设置'
  return <dialog ref={ref} className={queue?'queueDialog':'settingsDialog'} aria-label={title} onCancel={e=>saving?e.preventDefault():close()}>
    <div className="row prefTitle"><b>{title}</b><button aria-label="关闭" title="关闭" disabled={saving} onClick={close}><X/></button></div>
    {queue?<Queue/>:<Settings initial={{settings:0,schedule:1,codePrefs:2,chatPrefs:3,skillPrefs:4,mcpPrefs:5,lspPrefs:6}[kind]}
      saving={saving} setSaving={setSaving} previewEditorTheme={previewEditorTheme}/>}
  </dialog>
}
