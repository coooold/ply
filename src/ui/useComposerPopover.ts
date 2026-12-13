import {useEffect,useLayoutEffect,useRef,useState} from 'react'
import type {Thread} from '../domain/workflow.ts'

export function useComposerPopover(channel:Thread|undefined,disabled=false){
  const [open,setOpen]=useState(false)
  const container=useRef<HTMLDivElement>(null)
  const trigger=useRef<HTMLButtonElement>(null)
  useLayoutEffect(()=>{setOpen(false)},[channel,disabled])
  useEffect(()=>{
    if(!open)return
    function dismissOutside(event:Event){
      if(event.target instanceof Node&&!container.current?.contains(event.target))setOpen(false)
    }
    function dismissOnFocusOutside(event:FocusEvent){
      if(event.target!==document.body)dismissOutside(event)
    }
    function dismissOnEscape(event:KeyboardEvent){
      if(event.key!=='Escape'||event.defaultPrevented)return
      const target=event.target
      if(target!==document.body&&target!==document&&!(target instanceof Node&&container.current?.contains(target)))return
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
      trigger.current?.focus({preventScroll:true})
    }
    document.addEventListener('pointerdown',dismissOutside)
    document.addEventListener('focusin',dismissOnFocusOutside,true)
    document.addEventListener('keydown',dismissOnEscape)
    return ()=>{
      document.removeEventListener('pointerdown',dismissOutside)
      document.removeEventListener('focusin',dismissOnFocusOutside,true)
      document.removeEventListener('keydown',dismissOnEscape)
    }
  },[open])
  return {
    open,containerProps:{ref:container},
    triggerProps:{ref:trigger,'aria-expanded':open,onClick:()=>setOpen(value=>!value)}
  }
}
