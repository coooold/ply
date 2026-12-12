import {useId, useRef} from 'react'
import {Folder, FolderPlus, Link2, Star, X} from 'lucide-react'
import {requestScope, requestThreads, setRequestProjects} from '../domain/directories.ts'
import type {ChatProject, Request, SoloChat} from '../domain/workflow.ts'
import {useApp} from './context'
import {GitCompletion} from './GitCompletion'
import {syncPlans} from '../application/planActions.ts'

export function ProjectLinks({target}: {target: Request | SoloChat}) {
  const {w, projects, connect, edit, locked, running, loadProject, exclusive, notify} = useApp()
  const id = useId()
  const close = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLElement>(null)
  const request = 'tasks' in target ? target : undefined
  const gitFlow = request?.gitFlow
  const scope = 'tasks' in target ? requestScope(target) : target.projects ?? []
  const busy = running.some(job => job.channel === (request?.talk ?? target) || (request && requestThreads(request).some(t => t === job.channel)))
  const available = new Set(projects.map(project => project.root))
  const options = (w.projects ?? []).filter(project =>
    !project.folder && available.has(project.root) && !scope.some(item => item.root === project.root))
  const label = '管理关联项目 ' + target.title

  function save(projects: ChatProject[]) {
    if (locked || busy || gitFlow) return false
    const linked = edit(() => {
      if ('tasks' in target) setRequestProjects(target, projects)
      else target.projects = projects
    })
    if (linked && request && (w.chat >= 0 || w.requests[w.active] !== request))
      void syncPlans(request, edit).catch(error => notify(String(error)))
    return linked
  }

  return <>
    {!request && <button type="button" className={'sidebar-icon' + (scope.length ? ' linked' : '')}
      popoverTarget={id} aria-label={label} aria-haspopup="dialog"
      title={[label, ...scope.map(project => project.name)].join('\n')}><Link2 aria-hidden="true"/></button>}
    <section ref={panel} id={id} popover="auto" className="project-links" role="dialog" aria-labelledby={id + '-title'}
      onToggle={event => {
        if (event.newState === 'open') close.current?.focus({preventScroll: true})
      }}
      onBeforeToggle={event => {
        if (event.newState !== 'open') return
        const row = event.currentTarget.parentElement!
        const anchor = row.getBoundingClientRect()
        const sidebar = row.closest('.workspace-sidebar')?.getBoundingClientRect()
        event.currentTarget.style.setProperty('--links-left', `${(sidebar?.right ?? anchor.right) + 4}px`)
        event.currentTarget.style.setProperty('--links-top', `${anchor.top}px`)
      }}>
      <div className="row project-links-heading">
        <h2 id={id + '-title'}>{request ? '工作空间配置' : '关联项目'}</h2>
        {request && <span title={request.title}>{request.title}</span>}
        <button ref={close} type="button" className="sidebar-icon" title="关闭" aria-label="关闭" popoverTarget={id} popoverTargetAction="hide"><X aria-hidden="true"/></button>
      </div>
      {busy && !gitFlow && <p className="project-links-notice" role="status">正在运行，结束后可修改项目。</p>}
      {scope.length ? <ul className="project-links-list" aria-label="已关联项目">
        {scope.map((project, index) => {
          const workspace = gitFlow?.workspaces.find(item => item.workspaceRoot === project.root)
          const active = workspace || project.root && available.has(project.root)
          const folder = w.projects?.some(item => item.root === project.root && item.folder)
          return <li className="row" key={project.root ?? project.name}>
          <Folder aria-hidden="true"/>
          <div className="project-links-entry" title={project.root ?? project.name}>
            <span>{project.name}</span>
            {workspace && <small title={workspace.branch}>{workspace.branch}</small>}
            {project.root && <small>{project.root}</small>}
            {!active && <small className="amber">{project.root&&!folder?'项目待验证':'缺少 Git 项目路径'}</small>}
          </div>
          {index === 0 && active ? <small className="project-links-primary">主项目</small> : !gitFlow && active &&
            <button type="button" className="sidebar-icon" disabled={locked || busy} title={'设为主项目 ' + project.name} aria-label={'设为主项目 ' + project.name}
              onClick={event => {
                const remove = event.currentTarget.nextElementSibling
                if (save([project, ...scope.filter(item => item !== project)]) && remove instanceof HTMLButtonElement) remove.focus()
              }}><Star aria-hidden="true"/></button>}
          {!gitFlow && <button type="button" className="sidebar-icon" disabled={locked || busy} title={'移除 ' + project.name} aria-label={'移除 ' + project.name}
            onClick={() => {
              if (save(scope.filter(item => item !== project))) close.current?.focus()
            }}><X aria-hidden="true"/></button>}
        </li>})}
      </ul> : <p className="project-links-empty">暂无关联项目</p>}
      {gitFlow && request ? <GitCompletion request={request}/> : <div className="row project-links-actions">
        <select aria-label="关联已有项目" value="" disabled={locked || busy || !options.length} onChange={event => {
          const project = options.find(item => item.root === event.target.value)
          if (!project) return
          const entry = {name: project.name, root: project.root}
          const replacing = scope.find(item => (!item.root || !available.has(item.root)) && item.name.toLowerCase() === project.name.toLowerCase())
          const next = replacing ? scope.map(item => item === replacing ? entry : item) : [...scope, entry]
          void exclusive(async () => {
            await loadProject(project.root, true)
            save(next)
          })
        }}>
          <option value="" disabled>{options.length ? '选择已有项目' : '暂无可关联的项目'}</option>
          {options.map(project => <option key={project.root} value={project.root}>{project.name} · {project.root}</option>)}
        </select>
        <button type="button" className="btn" disabled={locked || busy} onClick={() => {
          panel.current?.hidePopover()
          connect(target)
        }}><FolderPlus aria-hidden="true"/>添加本地项目</button>
      </div>}
    </section>
  </>
}
