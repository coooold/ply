import {useEffect,useRef,useState} from 'react'
import type {EditorTheme} from '../domain/workflow.ts'
import {NewRequest} from './NewRequest'
import {X} from 'lucide-react'
import {useApp,type Modal} from './context'
import {Settings,Queue} from './Settings'
import {GlobalSearch} from './GlobalSearch'
import {useI18n} from '../i18n/index.ts'

type DialogKind=Exclude<Modal,import('./context').Action>
type DialogProps={kind:DialogKind,previewEditorTheme:(theme:EditorTheme)=>void}
export function Dialogs({kind,previewEditorTheme}:DialogProps){
  if(kind==='newRequest')return <NewRequest/>
  if(kind==='search')return <GlobalSearch/>
  return <ToolsDialog kind={kind} previewEditorTheme={previewEditorTheme}/>
}
function ToolsDialog({kind,previewEditorTheme}:DialogProps&{kind:Exclude<DialogKind,'newRequest'|'search'>}){
  const {modal}=useApp()
  const {t}=useI18n()
  const [saving,setSaving]=useState(false)
  const ref=useRef<HTMLDialogElement>(null)
  const close=()=>modal(null)
  useEffect(()=>{const d=ref.current!;d.showModal();d.querySelector<HTMLElement>('input,textarea')?.focus();return ()=>d.close()},[])
  const queue=kind==='queue'
  const title=t(queue?'sidebar.queueTitle':'settings.title')
  const closeLabel=t('common.close')
  return <dialog ref={ref} className={queue?'queueDialog':'settingsDialog'} aria-label={title} onCancel={e=>{
    e.preventDefault()
    if(!saving)close()
  }}>
    <div className="row prefTitle"><b>{title}</b><button aria-label={closeLabel} title={closeLabel} disabled={saving} onClick={close}><X aria-hidden="true"/></button></div>
    {queue?<Queue/>:<Settings initial={kind}
      saving={saving} setSaving={setSaving} previewEditorTheme={previewEditorTheme}/>}
  </dialog>
}
