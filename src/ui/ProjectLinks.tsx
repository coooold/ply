import {useId, useLayoutEffect, useRef, type ReactNode} from 'react'
import {Folder, FolderPlus, Link2, Plus, Star, X} from 'lucide-react'
import {requestScope, requestThreads, setRequestProjects} from '../domain/directories.ts'
import type {ChatProject, Request, SoloChat} from '../domain/workflow.ts'
import {useI18n} from '../i18n/index.ts'
import {useApp} from './context'
import {GitCompletion} from './GitCompletion'
import {syncPlans} from '../application/planActions.ts'

type ProjectLinksProps =
  | {mode: 'add', target: SoloChat, statusTrigger?: never}
  | {mode?: 'manage', target: Request | SoloChat, statusTrigger?: {content: ReactNode, context: string}}

function positionAbove(panel: HTMLElement, trigger: HTMLButtonElement) {
  const anchor = trigger.getBoundingClientRect()
  panel.style.setProperty('--links-left', `${anchor.left}px`)
  panel.style.setProperty('--links-top', `${anchor.top}px`)
}

export function ProjectLinks({target, mode, statusTrigger}: ProjectLinksProps) {
  const {w, projects, connect, edit, locked, running, loadProject, exclusive, notify} = useApp()
  const {t} = useI18n()
  const id = useId()
  const close = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const adding = mode === 'add'
  const request = 'tasks' in target ? target : undefined
  const gitFlow = request?.gitFlow
  const scope = 'tasks' in target ? requestScope(target) : target.projects ?? []
  const busy = running.some(job => job.channel === (request?.talk ?? target) || (request && requestThreads(request).some(t => t === job.channel)))
  const available = new Set(projects.filter(project => !project.folder).map(project => project.root))
  const verified = useRef(available)
  const options = (w.projects ?? []).filter(project =>
    !project.folder && available.has(project.root) && !scope.some(item => item.root === project.root))
  const label = adding ? t('sidebar.addLinkedProject') : statusTrigger ? statusTrigger.context + ' · ' + t('sidebar.manageProjects') :
    t('sidebar.manageNamedProjects', {name: target.title})

  useLayoutEffect(() => { verified.current = available }, [available])
  useLayoutEffect(() => {
    const element = panel.current
    const button = trigger.current
    const reposition = () => {
      if (element?.matches(':popover-open') && button) positionAbove(element, button)
    }
    if (adding) window.addEventListener('resize', reposition)
    return () => {
      if (adding) window.removeEventListener('resize', reposition)
      if (element?.matches(':popover-open')) element.hidePopover()
    }
  }, [target, adding])

  function save(projects: ChatProject[]) {
    if (locked || busy || request?.gitFlow) return false
    const linked = edit(() => {
      if ('tasks' in target) setRequestProjects(target, projects)
      else target.projects = projects
    })
    if (linked && request && (w.chat >= 0 || w.requests[w.active] !== request))
      void syncPlans(request, edit).catch(error => notify(String(error)))
    return linked
  }

  return <>
    {adding ? <button ref={trigger} type="button" className="project-links-add-trigger"
      popoverTarget={id} aria-haspopup="dialog" title={label}><Plus aria-hidden="true"/>{label}</button> :
      !request && <button type="button" className={statusTrigger ? 'row sidebar-project-trigger' : 'sidebar-icon' + (scope.length ? ' linked' : '')}
      popoverTarget={id} aria-label={label} aria-haspopup="dialog"
      title={[label, ...scope.map(project => project.name)].join('\n')}>{statusTrigger?.content ?? <Link2 aria-hidden="true"/>}</button>}
    <section ref={panel} id={id} popover="auto" className={adding ? 'project-links project-links-add' : 'project-links'} role="dialog" aria-labelledby={id + '-title'}
      onToggle={event => {
        if (event.newState === 'open') close.current?.focus({preventScroll: true})
      }}
      onBeforeToggle={event => {
        if (event.newState !== 'open') return
        if (trigger.current) {
          positionAbove(event.currentTarget, trigger.current)
          return
        }
        const row = event.currentTarget.parentElement!
        const anchor = row.getBoundingClientRect()
        const sidebar = row.closest('.workspace-sidebar')?.getBoundingClientRect()
        event.currentTarget.style.setProperty('--links-left', `${(sidebar?.right ?? anchor.right) + 4}px`)
        event.currentTarget.style.setProperty('--links-top', `${anchor.top}px`)
      }}>
      <div className="row project-links-heading">
        <h2 id={id + '-title'}>{adding ? label : t(request ? 'sidebar.workspaceConfig' : 'sidebar.linkedProjects')}</h2>
        {request && <span title={request.title}>{request.title}</span>}
        <button ref={close} type="button" className="sidebar-icon" title={t('common.close')} aria-label={t('common.close')} popoverTarget={id} popoverTargetAction="hide"><X aria-hidden="true"/></button>
      </div>
      {busy && !gitFlow && <p className="project-links-notice" role="status">{t('sidebar.projectBusy')}</p>}
      {!adding && (scope.length ? <ul className="project-links-list" aria-label={t('sidebar.linkedList')}>
        {scope.map((project, index) => {
          const workspace = gitFlow?.workspaces.find(item => item.workspaceRoot === project.root)
          const active = workspace || project.root && available.has(project.root)
          const folder = w.projects?.some(item => item.root === project.root && item.folder)
          const setPrimary = t('sidebar.setPrimary', {name: project.name})
          const removeProject = t('sidebar.removeProject', {name: project.name})
          return <li className="row" key={project.root ?? project.name}>
          <Folder aria-hidden="true"/>
          <div className="project-links-entry" title={project.root ?? project.name}>
            <span>{project.name}</span>
            {workspace && <small title={workspace.branch}>{workspace.branch}</small>}
            {project.root && <small>{project.root}</small>}
            {!active && <small className="amber">{t(project.root && !folder ? 'sidebar.projectUnverified' : 'sidebar.missingGitPath')}</small>}
          </div>
          {index === 0 && active ? <small className="project-links-primary">{t('sidebar.primaryProject')}</small> : !gitFlow && active &&
            <button type="button" className="sidebar-icon" disabled={locked || busy} title={setPrimary} aria-label={setPrimary}
              onClick={event => {
                const remove = event.currentTarget.nextElementSibling
                if (save([project, ...scope.filter(item => item !== project)]) && remove instanceof HTMLButtonElement) remove.focus()
              }}><Star aria-hidden="true"/></button>}
          {!gitFlow && <button type="button" className="sidebar-icon" disabled={locked || busy} title={removeProject} aria-label={removeProject}
            onClick={() => {
              if (save(scope.filter(item => item !== project))) close.current?.focus()
            }}><X aria-hidden="true"/></button>}
        </li>})}
      </ul> : <p className="project-links-empty">{t('sidebar.noLinkedProjects')}</p>)}
      {gitFlow && request ? <GitCompletion request={request}/> : <div className="row project-links-actions">
        <select aria-label={t('sidebar.linkExisting')} value="" disabled={locked || busy || !options.length} onChange={event => {
          const project = options.find(item => item.root === event.target.value)
          if (!project) return
          const entry = {name: project.name, root: project.root}
          void exclusive(async () => {
            await loadProject(project.root, true)
            // Keep the originating target, but merge with its scope after the refresh.
            const current = 'tasks' in target ? requestScope(target) : target.projects ?? []
            if (current.some(item => item.root === entry.root)) return
            const replacing = current.findIndex(item => (!item.root || !verified.current.has(item.root)) &&
              item.name.toLowerCase() === entry.name.toLowerCase())
            const next = [...current]
            next[replacing < 0 ? next.length : replacing] = entry
            save(next)
          })
        }}>
          <option value="" disabled>{t(options.length ? 'sidebar.chooseProject' : 'sidebar.noAvailableProjects')}</option>
          {options.map(project => <option key={project.root} value={project.root}>{project.name} · {project.root}</option>)}
        </select>
        <button type="button" className="btn" disabled={locked || busy} onClick={() => {
          panel.current?.hidePopover()
          connect(target)
        }}><FolderPlus aria-hidden="true"/>{t('sidebar.addLocalProject')}</button>
      </div>}
    </section>
  </>
}
