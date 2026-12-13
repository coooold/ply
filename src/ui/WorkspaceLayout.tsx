import {useEffect, useRef, useState, type CSSProperties, type ReactNode} from 'react'
import type {Workspace} from '../domain/workflow.ts'
import {useI18n} from '../i18n/index.ts'
import {SidebarMenus} from './SidebarMenu'
import './workspace-layout.css'

type PanelWidths = NonNullable<Workspace['panelWidths']>
type Panel = keyof PanelWidths
type Resize = {panel: Panel, width: number}
type Drag = {panel: Panel, pointer: number, x: number, width: number}

const sidebarMin = 168, sidebarMax = 360
const chatMin = 400, chatMax = 760
const workMin = 352
const keyStep = 16

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value))
}

function preferred(saved: number | undefined, fallback: number) {
  return typeof saved === 'number' && Number.isFinite(saved) ? Math.round(saved) : fallback
}

export function WorkspaceLayout({sidebar, chat, work, locked, widths, onResize}: {
  sidebar: ReactNode, chat: ReactNode, work?: ReactNode, locked: boolean,
  widths?: PanelWidths, onResize: (resize: Resize) => void
}) {
  const {t} = useI18n()
  const root = useRef<HTMLElement>(null)
  const drag = useRef<Drag>(undefined)
  const [space, setSpace] = useState(() => Math.max(innerWidth, sidebarMin + chatMin + workMin))
  const [preview, setPreview] = useState<Resize>()
  const maxSidebar = work ? clamp(space - chatMin - workMin, sidebarMin, sidebarMax) : sidebarMax
  const sidebarFallback = clamp(Math.round(space * .17), 190, 226)
  const sidebarWidth = clamp(preferred(preview?.panel === 'sidebar' ? preview.width : widths?.sidebar, sidebarFallback),
    sidebarMin, maxSidebar)
  const maxChat = clamp(space - sidebarWidth - workMin, chatMin, chatMax)
  const chatFallback = Math.max(chatMin, Math.round(space * .26))
  const chatWidth = clamp(preferred(preview?.panel === 'chat' ? preview.width : widths?.chat, chatFallback), chatMin, maxChat)

  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setSpace(Math.floor(entry.contentRect.width)))
    observer.observe(root.current!)
    return () => observer.disconnect()
  }, [])

  function splitter(panel: Panel, width: number, min: number, max: number) {
    const label = t(panel === 'sidebar' ? 'workspace.resizeSidebar' : 'workspace.resizeChat')
    const fromPointer = (x: number, active: Drag) => clamp(Math.round(active.width + x - active.x), min, max)
    return <div className={'workspace-splitter ' + panel + '-splitter'} role="separator" tabIndex={0}
      aria-label={label} aria-controls={panel === 'sidebar' ? 'workspace-sidebar' : 'workspace-chat'}
      aria-orientation="vertical" aria-valuemin={min} aria-valuemax={max} aria-valuenow={width} title={label}
      data-resizing={preview?.panel === panel || undefined}
      onPointerDown={event => {
        if (!event.isPrimary || event.button !== 0 || drag.current) return
        event.preventDefault()
        event.currentTarget.setPointerCapture(event.pointerId)
        drag.current = {panel, pointer: event.pointerId, x: event.clientX, width}
        setPreview({panel, width})
      }}
      onPointerMove={event => {
        const active = drag.current
        if (active?.panel === panel && active.pointer === event.pointerId) {
          setPreview({panel, width: fromPointer(event.clientX, active)})
        }
      }}
      onPointerUp={event => {
        const active = drag.current
        if (active?.panel !== panel || active.pointer !== event.pointerId) return
        const next = fromPointer(event.clientX, active)
        drag.current = undefined
        setPreview(undefined)
        // A window resize can clamp the preview without any pointer movement.
        if (event.clientX !== active.x && next !== active.width) onResize({panel, width: next})
      }}
      onLostPointerCapture={event => {
        if (drag.current?.panel !== panel || drag.current.pointer !== event.pointerId) return
        drag.current = undefined
        setPreview(undefined)
      }}
      onKeyDown={event => {
        if (drag.current || event.ctrlKey || event.altKey || event.metaKey) return
        let next: number
        switch (event.key) {
          case 'ArrowLeft': next = width - keyStep; break
          case 'ArrowRight': next = width + keyStep; break
          case 'Home': next = min; break
          case 'End': next = max; break
          default: return
        }
        event.preventDefault()
        next = clamp(next, min, max)
        if (next !== width) onResize({panel, width: next})
      }}/>
  }

  return <main ref={root} className={work ? 'workspace-layout' : 'workspace-layout chat-only'} inert={locked}
    style={{'--sidebar-width': `${sidebarWidth}px`, '--chat-width': `${chatWidth}px`} as CSSProperties}
    onContextMenu={event => {
      if (getComputedStyle(event.target as Element).userSelect === 'none') event.preventDefault()
    }}>
    <SidebarMenus>
      {sidebar}
      {splitter('sidebar', sidebarWidth, sidebarMin, maxSidebar)}
      {chat}
      {work && splitter('chat', chatWidth, chatMin, maxChat)}
      {work}
    </SidebarMenus>
  </main>
}
