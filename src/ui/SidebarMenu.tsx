import {createContext, useContext, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode} from 'react'
import {Copy, type LucideIcon} from 'lucide-react'
import {useI18n} from '../i18n/index.ts'
import {useApp} from './context'
import {openAfterContextMenuRelease} from './contextMenuRelease'

type Action = {label: string, icon: LucideIcon, run: () => void, separate?: boolean}
type Menu = {name: string, actions: Action[], x: number, y: number, trigger: HTMLElement}
const ShowMenu = createContext<((menu: Menu) => void) | null>(null)

export function useSidebarMenu() {
  const show = useContext(ShowMenu)!
  const {notify} = useApp()
  const {t} = useI18n()
  function copy(label: string, value: string): Action {
    return {label, icon: Copy, run: async () => {
      try {
        await navigator.clipboard.writeText(value)
        notify(t('sidebar.copied'))
      } catch {
        notify(t('sidebar.copyFailed'))
      }
    }}
  }
  function menu(name: string, items: (row: HTMLElement) => (Action | false | undefined)[]) {
    function open(event: MouseEvent<HTMLElement> | KeyboardEvent<HTMLElement>) {
      const row = event.currentTarget
      const target = event.target as Element
      if (target.closest('[popover]')) return
      event.preventDefault()
      event.stopPropagation()
      const trigger = target.closest('button') ?? row.querySelector('button.line, button') ?? row
      const actions = items(row).filter((item): item is Action => !!item)
      if (!actions.length) return
      const rect = trigger.getBoundingClientRect()
      const pointer = 'clientX' in event && (event.clientX || event.clientY) ? event : null
      const open = () => show({name, actions, trigger, x: pointer?.clientX ?? rect.left + 8, y: pointer?.clientY ?? rect.bottom})
      if (pointer) openAfterContextMenuRelease(pointer.nativeEvent, trigger, open)
      else open()
    }
    return {
      onContextMenu: open,
      onKeyDown(event: KeyboardEvent<HTMLElement>) {
        if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) open(event)
      }
    }
  }
  return {menu, copy}
}

export function SidebarMenus({children}: {children: ReactNode}) {
  const [menu, show] = useState<Menu>()
  const panel = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (!menu) return
    const element = panel.current!
    element.showPopover()
    const {width, height} = element.getBoundingClientRect()
    element.style.left = Math.max(4, Math.min(menu.x, innerWidth - width - 4)) + 'px'
    element.style.top = Math.max(4, Math.min(menu.y, innerHeight - height - 4)) + 'px'
    element.querySelector('button')?.focus({preventScroll: true})
    const anchor = menu.trigger.getBoundingClientRect()
    const dismiss = (event: Event) => {
      if (event.target === window) return element.hidePopover()
      if (!(event.target instanceof Node && event.target.contains(menu.trigger))) return
      // An earlier scroll into view can dispatch its event after the menu opens.
      const rect = menu.trigger.getBoundingClientRect()
      if (rect.top !== anchor.top || rect.left !== anchor.left) element.hidePopover()
    }
    window.addEventListener('scroll', dismiss, true)
    window.addEventListener('resize', dismiss)
    window.addEventListener('blur', dismiss)
    return () => {
      window.removeEventListener('scroll', dismiss, true)
      window.removeEventListener('resize', dismiss)
      window.removeEventListener('blur', dismiss)
    }
  }, [menu])

  function close() {
    panel.current?.hidePopover()
    menu?.trigger.focus({preventScroll: true})
  }
  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    const buttons = Array.from(event.currentTarget.querySelectorAll('button'))
    const index = buttons.indexOf(event.target as HTMLButtonElement)
    switch (event.key) {
      case 'ArrowDown': buttons[(index + 1) % buttons.length].focus(); break
      case 'ArrowUp': buttons.at(index - 1)?.focus(); break
      case 'Home': buttons[0].focus(); break
      case 'End': buttons.at(-1)?.focus(); break
      case 'Escape': close(); break
      case 'Tab': close(); return
      default: return
    }
    event.preventDefault()
    event.stopPropagation()
  }
  return <ShowMenu.Provider value={show}>
    {children}
    {menu && <div ref={panel} className="sidebar-menu" role="menu" aria-label={menu.name} popover="auto"
      onBeforeToggle={event => {if (event.newState === 'closed') show(undefined)}}
      onContextMenu={event => event.preventDefault()} onKeyDown={navigate}>
      {menu.actions.map(({label, icon: Icon, run, separate}) =>
        <button type="button" role="menuitem" tabIndex={-1} key={label} className={separate ? 'separate' : ''}
          onClick={() => {close(); run()}}><Icon aria-hidden="true"/>{label}</button>)}
    </div>}
  </ShowMenu.Provider>
}
