import {useEffect,useLayoutEffect,useRef,useState,type FocusEvent,type KeyboardEvent} from 'react'
import type {Thread} from '../domain/workflow.ts'

export function useComposerPopover(channel:Thread|undefined,disabled=false){
  const [open,setOpen]=useState(false)
  const container=useRef<HTMLDivElement>(null)
  const trigger=useRef<HTMLButtonElement>(null)
  useLayoutEffect(()=>{setOpen(false)},[channel,disabled])
  useEffect(()=>{
    if(!open)return
    function dismissOutside(event:PointerEvent){
      if(event.target instanceof Node&&!container.current?.contains(event.target))setOpen(false)
    }
    document.addEventListener('pointerdown',dismissOutside)
    return ()=>document.removeEventListener('pointerdown',dismissOutside)
  },[open])
  function onBlur(e:FocusEvent<HTMLDivElement>){
    if(open&&e.relatedTarget&&!e.currentTarget.contains(e.relatedTarget))setOpen(false)
  }
  function onKeyDown(e:KeyboardEvent<HTMLDivElement>){
    if(e.key==='Escape'&&open){
      e.preventDefault()
      e.stopPropagation()
      setOpen(false)
      trigger.current?.focus()
    }
  }
  return {
    open,containerProps:{ref:container,onBlur,onKeyDown},
    triggerProps:{ref:trigger,'aria-expanded':open,onClick:()=>setOpen(value=>!value)}
  }
}
