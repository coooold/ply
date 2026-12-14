import {nodeConversation,statusLabel,targetTitle} from './statusLabel'
import {useLayoutEffect, useRef, useState, type DragEvent, type ReactNode} from 'react'
import {Check, ChevronDown, ChevronRight, Circle, CircleDot, FileDiff, GitBranch, GitCommitHorizontal, GitFork, Trash2, Inbox, Link2, ListTree, LoaderCircle, MessageSquare, Pause, Pencil, Play, Plus, Settings2} from 'lucide-react'
import {defaultWorkspaceName, label, openTask, type Request, type SoloChat, type Task, type Thread} from '../domain/workflow.ts'
import {openTaskSession} from '../domain/sessionEditor.ts'
import {conversationOptions} from '../domain/agents.ts'
import {inbox,planPending,runScope,taskTreeActions,visit} from '../domain/taskRuns.ts'
import {flowOf} from '../domain/requestFlow.ts'
import {nodeReached} from '../domain/flowDefinition.ts'
import {movePlanTask, planChildrenByParent, removePlanTask} from '../domain/planTree.ts'
import {useI18n} from '../i18n/index.ts'
import {useApp, type LiveJob} from './context'
import {ProjectLinks} from './ProjectLinks'
import {DeleteChat} from './DeleteChat'
import {DeleteRequirement} from './DeleteRequirement'
import {DeliveryPanel} from './Delivery'
import {useSidebarMenu} from './SidebarMenu'
import {activeChatTarget} from './useChatAttachments'
import './navigation.css'

type NamedItem = SoloChat | Request | Task
type Rename = (item: NamedItem) => void

function RenameDialog({item, close}: {item: NamedItem, close: () => void}) {
  const {w, edit} = useApp()
  const {t} = useI18n()
  const ref = useRef<HTMLDialogElement>(null)
  const [titleKey, fieldKey] = 'tasks' in item ? ['sidebar.renameRequirement', 'sidebar.requirementName'] as const :
    'name' in item ? ['sidebar.renameTask', 'sidebar.taskName'] as const : ['sidebar.renameChat', 'sidebar.chatName'] as const
  const [value, setValue] = useState('name' in item ? item.name : 'untitled' in item && item.untitled ? t('sidebar.untitled') : item.title)
  const name = value.trim()
  const duplicate = 'tasks' in item && w.requests.some(request => request !== item && request.title === name)
  useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    dialog.querySelector('input')?.select()
    return () => dialog.close()
  }, [])
  return <dialog ref={ref} className="sidebar-rename" aria-label={t(titleKey)} onCancel={close}>
    <form onSubmit={event => {
      event.preventDefault()
      if (name && !duplicate && edit(() => {
        if ('name' in item) item.name = name
        else {
          item.title = name
          if (!('tasks' in item)) item.untitled = false
        }
      })) close()
    }}>
      <label>{t(fieldKey)}<input className="input" required maxLength={100} value={value} onChange={event => setValue(event.target.value)}/></label>
      {duplicate && <p role="alert" className="amber">{t('sidebar.duplicateRequirement')}</p>}
      <div className="row bottom">
        <button type="button" className="btn" onClick={close}>{t('common.cancel')}</button>
        <button className="primary" disabled={!name || duplicate}>{t('common.save')}</button>
      </div>
    </form>
  </dialog>
}

function showProjects(row: HTMLElement) {
  row.querySelector<HTMLElement>('.project-links')?.showPopover()
}

function useOpenTaskReview() {
  const {w, edit, showChanges} = useApp()
  return (request: Request, task: Task) => {
    const index = w.requests.indexOf(request)
    if (index >= 0 && request.tasks.includes(task) && edit(() => openTaskSession(w, index, task)))
      showChanges(task, 'review')
  }
}

function useTaskMenu(rename: Rename) {
  const {menu, copy} = useSidebarMenu()
  const {w, edit, modal, showChanges} = useApp()
  const {t} = useI18n()
  return (index: number, task: Task, plan?: Request) => menu(label(task), () => [
    {label: t('sidebar.openTask'), icon: MessageSquare, run: () => edit(() => openTaskSession(w, index, task))},
    task.kind !== '设计' && {label:t('sidebar.taskChanges'),icon:FileDiff,run:()=>{
      if(edit(()=>openTaskSession(w,index,task)))showChanges(task)
    }},
    ...task.deps.flatMap(id => {
      const parent = w.requests[index].tasks.find(t => t.id === id)
      return parent ? [{label: t('sidebar.openDependency', {id: 'T' + id}), icon: GitFork, run: () => edit(() => openTaskSession(w, index, parent))}] : []
    }),
    plan && {label: t('sidebar.addBelow'), icon: Plus, separate: true,
      run: () => modal({kind: 'newTask', request: plan, placement: {target: task, position: 'after'}})},
    plan && {label: t('sidebar.addChild'), icon: ListTree,
      run: () => modal({kind: 'newTask', request: plan, placement: {target: task, position: 'inside'}})},
    {label: t('sidebar.renameTask'), icon: Pencil, separate: true, run: () => rename(task)},
    copy(t('sidebar.copyTaskName'), task.name),
    copy(t('sidebar.copyTaskId'), 'T' + task.id),
    plan && {label: t('sidebar.deleteTask'), icon: Trash2, separate: true, run: () => edit(() => removePlanTask(plan, task))}
  ])
}

function threadStatus(channel: Thread, running: LiveJob[], paused = false) {
  if (running.some(job => job.channel === channel)) return '运行中'
  if (channel.hold) return channel.hold
  if (paused) return '已暂停'
  if (channel.queue?.length) return '排队中'
  return channel.draft.trim() ? '草稿' : ''
}

function Status({text}: {text: string}) {
  const {t} = useI18n()
  if (!text) return null
  const title = statusLabel(text, t)
  return <small title={title} className={'sidebar-thread-state ' + (text === '运行中' ? 'blue' : text === '已完成' ? 'green' : 'amber')}>{title}</small>
}

function Arrow({open}: {open: boolean}) {
  return open ? <ChevronDown aria-hidden="true"/> : <ChevronRight aria-hidden="true"/>
}

const nodeStates = {
  running: LoaderCircle,
  complete: Check,
  paused: Pause,
  held: CircleDot,
  blocked: CircleDot,
  queued: CircleDot,
  awaitingReply: MessageSquare,
  current: CircleDot,
  pending: Circle
}

function RequestFlow({request, active, children}: {request: Request, active: boolean, children: ReactNode}) {
  const {running, showNode, openNode, modal} = useApp()
  const {t} = useI18n()
  const flow = flowOf(request)
  const plan = flow.definition.nodes.find(node => node.id === 'plan') ??
    flow.definition.nodes.find(node => node.tools?.includes('create_tasks'))
  const add = <button className="sidebar-icon sidebar-plan-add" onClick={() => modal({kind: 'newTask', request})}
    title={t('sidebar.newTask')} aria-label={t('sidebar.newTask')}><Plus aria-hidden="true"/></button>
  return <ol className="sidebar-flow" aria-label={t('sidebar.nodes', {name: request.title})}>
    {flow.definition.nodes.map(node => {
      const reached = nodeReached(flow, node.id)
      const selected = active && request.activeNode === node.id
      const {current,state,label:status,title,reason} = nodeConversation(request,node.id,running,t)
      const Marker = nodeStates[state]
      const executeLabel = t('sidebar.runNode', {name:title})
      return <li className="sidebar-flow-row" key={node.id} data-node-id={node.id} data-state={state} data-selected={selected || undefined}>
        <div className="sidebar-flow-line">
          <button className="line sidebar-flow-node" disabled={!reached} aria-label={title} aria-description={reason||status}
            aria-current={selected ? 'true' : undefined} title={title + ' · ' + (reason||status)} onClick={() => showNode(request, node.id)}>
            <Marker aria-hidden="true"/><span>{title}</span><small>{status}</small>
          </button>
          {node === plan && add}
          {current&&(state==='current'||state==='held')&&<button className="sidebar-icon sidebar-flow-run" onClick={() => openNode(request, node.id)}
            aria-label={executeLabel} title={executeLabel}><Play aria-hidden="true"/></button>}
        </div>
        {node === plan && children}
      </li>
    })}
    {!plan && <li>{add}{children}</li>}
  </ol>
}

function dropPosition(event: DragEvent) {
  const {top, height} = event.currentTarget.getBoundingClientRect()
  const ratio = (event.clientY - top) / height
  return ratio < .3 ? 'before' : ratio > .7 ? 'after' : 'inside'
}

function PlanTree({request, index, current, statuses, rename}: {request: Request, index: number, current?: Task, statuses: Map<Task, string>, rename: Rename}) {
  const {w, edit, modal, running, sendUserText} = useApp()
  const {locale, t} = useI18n()
  const taskMenu = useTaskMenu(rename)
  const openReview = useOpenTaskReview()
  const children = planChildrenByParent(request)
  const collapsed = new Set(request.collapsedBranches)
  const drag = useRef<{task: Task, branch: HTMLElement} | null>(null)
  const [drop, setDrop] = useState<{task: Task, position: ReturnType<typeof dropPosition>}>()

  function toggle(key: string) {
    if (collapsed.has(key)) collapsed.delete(key)
    else collapsed.add(key)
    edit(() => {request.collapsedBranches = [...collapsed]})
  }

  function finishDrag() {
    drag.current = null
    setDrop(undefined)
  }

  function startTask(task: Task) {
    const index = w.requests.indexOf(request)
    if (index < 0 || !request.tasks.includes(task)) return
    const actions = taskTreeActions(request, task, running)
    if (actions && edit(() => openTaskSession(w, index, task))) void sendUserText(task.talk, t(actions.start))
  }

  function taskRow(task: Task, depth: number): ReactNode {
    const status = statuses.get(task)
    const active = task === current
    const nested = children.get(task.id)
    const key = 'plan:' + task.id
    const expanded = !collapsed.has(key)
    const toggleTitle = t(expanded ? 'sidebar.collapse' : 'sidebar.expand', {name: 'T' + task.id})
    const actions = taskTreeActions(request, task, running)
    const detail = [label(task), conversationOptions(task.talk).agent]
    if (status) detail.push(statusLabel(status, t))
    if (task.deps.length) {
      const ids = new Intl.ListFormat(locale, {type: 'unit', style: 'short'}).format(task.deps.map(id => 'T' + id))
      detail.push(t('sidebar.dependencies', {ids}))
    }
    return <li key={task.id} data-drop={drop?.task === task ? drop.position : undefined}>
      <div className="sidebar-task-row" data-tree-depth={depth} {...taskMenu(index, task, request)}
        onDragOver={event => {
          if (!drag.current || drag.current.branch.contains(event.currentTarget)) return
          event.preventDefault()
          event.dataTransfer.dropEffect = 'move'
          const position = dropPosition(event)
          if (drop?.task !== task || drop.position !== position) setDrop({task, position})
        }}
        onDragLeave={event => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDrop(undefined)
        }}
        onDrop={event => {
          const source = drag.current
          if (!source || source.branch.contains(event.currentTarget)) return
          event.preventDefault()
          finishDrag()
          edit(() => movePlanTask(request, source.task, task, dropPosition(event)))
        }}>
        {nested && <button className="sidebar-icon sidebar-task-toggle" aria-expanded={expanded} aria-label={toggleTitle}
          title={toggleTitle} onClick={() => toggle(key)}><Arrow open={expanded}/></button>}
        <button className={'line child sidebar-task' + (active ? ' active' : '')} draggable
          onDragStart={event => {
            drag.current = {task, branch: event.currentTarget.closest('li')!}
            event.dataTransfer.effectAllowed = 'move'
            event.dataTransfer.setData('application/x-ply2-task', String(task.id))
          }} onDragEnd={finishDrag}
          data-task={task.id} aria-current={active ? 'true' : undefined} title={detail.join(' · ')}
          onClick={() => edit(() => openTaskSession(w, index, task))}>
          <small>T{task.id}</small><span>{task.name}</span>
          {status && <Status text={status}/>}
        </button>
        <button className="sidebar-icon sidebar-task-add" title={t('sidebar.addBelow')} aria-label={t('sidebar.addBelow')}
          onClick={() => modal({kind: 'newTask', request, placement: {target: task, position: 'after'}})}><Plus aria-hidden="true"/></button>
        {actions && <div className="sidebar-task-actions">
          <button type="button" title={t('sidebar.taskStartLabel')} onClick={() => startTask(task)}>
            <Play aria-hidden="true"/>{t('sidebar.taskStartLabel')}
          </button>
          {actions.passReviewAndCommit && <button type="button" className="sidebar-task-review" title={t('taskChanges.passAndCommit')}
            onClick={() => openReview(request, task)}>
            <GitCommitHorizontal aria-hidden="true"/>{t('taskChanges.passAndCommit')}
          </button>}
        </div>}
      </div>
      {nested && expanded && <ul>{nested.map(child => taskRow(child, depth + 1))}</ul>}
    </li>
  }

  const roots = children.get(undefined)
  return roots ? <ul className="sidebar-task-tree" aria-label={t('sidebar.tasks')}>{roots.map(task => taskRow(task, 0))}</ul> : null
}

function RequestTree({request, index, statuses, rename}: {request: Request, index: number, statuses: Map<Task, string>, rename: Rename}) {
  const {w, r, t, edit, enqueuePlan,setRequestPaused,showNode} = useApp()
  const {t: tr} = useI18n()
  const [deleting, setDeleting] = useState(false)
  const [configuring,setConfiguring]=useState(false)
  const {menu} = useSidebarMenu()
  const active = w.chat < 0 && request === r
  const open = !request.folded
  const paused = request.paused
  function selectRequest() {
    const node=request.activeNode??(planPending(request)?request.flow?.current:undefined)
    if(node){showNode(request,node);return}
    edit(()=>{
      request.folded = false
      const task = request.tasks.find(item => item.id === request.selected) ?? request.tasks[0]
      if (task) openTask(w, index, task)
      else {
        w.active = index
        w.chat = -1
      }
    })
  }
  const toggle = () => edit(() => {request.folded = open})
  const togglePause = () => void setRequestPaused(request,!paused)
  const toggleTitle = tr(open ? 'sidebar.collapse' : 'sidebar.expand', {name: request.title})
  return <section className="request sidebar-request">
    <div className="sidebar-request-header" {...menu(request.title, row => [
      {label: tr('sidebar.flowSettings'), icon: Settings2, run: () => setConfiguring(true)},
      {label: tr('sidebar.workspaceConfig'), icon: Settings2, run: () => showProjects(row)},
      !planPending(request)&&request.tasks.some(item=>item.kind==='开发') && {label: tr('sidebar.runByDependencies'), icon: Play, run: () => enqueuePlan(request)},
      {label: tr(paused ? 'sidebar.resumeRequirement' : 'sidebar.pauseRequirement'), icon: paused ? Play : Pause, run: togglePause},
      {label: tr('sidebar.renameRequirement'), icon: Pencil, run: () => rename(request)},
      {label: tr('sidebar.deleteRequirement'), icon: Trash2, separate: true, run: () => setDeleting(true)}
    ])}>
      <button className="sidebar-icon sidebar-request-caret" aria-expanded={open} aria-label={toggleTitle}
        title={toggleTitle} onClick={toggle}><Arrow open={open}/></button>
      <button className={'line req' + (active ? ' current-request' : '')} title={request.title}
        onClick={selectRequest}>
        <span>{request.title}</span>
        {paused && !open && <Status text="已暂停"/>}
      </button>
      <ProjectLinks target={request}/>
      {paused && <button className="sidebar-icon amber" onClick={togglePause}
        aria-label={tr('sidebar.resumeRequirement')} title={tr('sidebar.resumeNamed', {name: request.title})}><Play aria-hidden="true"/></button>}
    </div>
    {deleting && <DeleteRequirement request={request} close={() => setDeleting(false)}/>}
    {configuring && <DeliveryPanel request={request} close={()=>setConfiguring(false)}/>}
    {open && <RequestFlow request={request} active={active}>
      <PlanTree request={request} index={index} current={active && !request.activeNode ? t : undefined} statuses={statuses} rename={rename}/>
    </RequestFlow>}
  </section>
}

function SidebarStatus({rename}: {rename: Rename}) {
  const app = useApp()
  const {w, files = [], projects, running, edit, modal, showChanges} = app
  const {t: tr, formatNumber} = useI18n()
  const {menu, copy} = useSidebarMenu()
  const taskMenu = useTaskMenu(rename)
  const openReview = useOpenTaskReview()
  const target = activeChatTarget(app)
  const solo = target?.solo
  const task = target?.task
  const primary = target && runScope(target)[0]
  const root = primary?.root
  const expected = root && target?.request?.gitFlow?.workspaces.find(workspace => workspace.workspaceRoot === root)?.branch
  const actual = root && projects.find(project => project.root === root)?.branch
  const mismatch = expected && actual && expected !== actual
  const branch = actual || expected || (root && task && files.find(file =>
    file.root === root && file.task === task && file.index === (typeof task.view === 'number' ? task.view : 0))?.source.branch)
  const workspaceName = w.settings.workspace === defaultWorkspaceName ? tr('sidebar.localWorkspace') : w.settings.workspace
  const context = [primary?.name, mismatch ? tr('sidebar.branchMismatch', {branch: expected}) : branch].filter(Boolean).join(' · ') ||
    (solo ? tr('sidebar.noLinkedProjects') : workspaceName)
  const contextTitle = mismatch ? tr('sidebar.branchMismatchHelp', {context, branch: actual}) : context
  const status = <>{branch && <GitBranch aria-hidden="true"/>}<span>{context}</span></>
  const active = running.filter(job => !job.testing).length
  const items = inbox(w)
  const expanded = items.length > 0 && !w.hideInbox

  function openItem(item: typeof items[number]) {
    if (item.reason === '待审查' && item.request && item.task && item.task.kind !== '设计') {
      openReview(item.request, item.task)
      return
    }
    if (edit(() => visit(w, item)))
      showChanges(item.reason === '待反馈' && item.task?.kind !== '设计' ? item.task : undefined)
  }

  return <footer className="sidebar-status" aria-label={tr('sidebar.workspaceStatus')}>
    <section className="sidebar-inbox">
      <div className="row">
        {items.length ? <button id="workspace-inbox-toggle" aria-expanded={expanded}
          aria-controls={expanded ? 'workspace-inbox-items' : undefined}
          onClick={() => edit(() => {w.hideInbox = expanded})}>
          <Arrow open={expanded}/>{tr('sidebar.inbox')} <span className="amber">{formatNumber(items.length)}</span>
        </button> : <span id="workspace-inbox-toggle" tabIndex={-1}><Inbox aria-hidden="true"/>{tr('sidebar.inbox')} {formatNumber(0)}</span>}
        <button title={tr('sidebar.runQueue')} aria-label={tr('sidebar.runningAgents')} onClick={() => modal('queue')}>{tr('sidebar.runCount', {active, limit: w.limit})}</button>
      </div>
      {expanded && <div id="workspace-inbox-items" className="pending">
        {items.map((item, index) => <button className="todo" key={index}
          title={[item.request?.title, targetTitle(item,tr), statusLabel(item.reason, tr)].filter(Boolean).join(' · ')}
          {...(item.task ? taskMenu(w.requests.indexOf(item.request!), item.task) : {})}
          onClick={() => openItem(item)}>
          <span className="row"><span>{targetTitle(item,tr)}</span><small className="amber">{statusLabel(item.reason, tr)}</small></span>
          {item.request && <small>{item.request.title}</small>}
        </button>)}
      </div>}
    </section>
    <div className="row">
      <div className={'row sidebar-context' + (mismatch ? ' amber' : '')} tabIndex={solo ? undefined : 0}
        title={contextTitle}
        {...menu(tr('sidebar.workspaceStatus'), () => [
          branch ? copy(tr('sidebar.copyBranch'), branch) : copy(tr('sidebar.copyWorkspace'), w.settings.workspace),
          root ? copy(tr('sidebar.copyPath'), root) : false
        ])}>
        {solo ? <ProjectLinks target={solo} statusTrigger={{content: status, context}}/> : status}
      </div>
      <button title={tr('sidebar.settingsShortcut')} aria-label={tr('sidebar.settings')} onClick={() => modal('settings')}><Settings2 aria-hidden="true"/></button>
    </div>
  </footer>
}

export function Navigation() {
  const {w, edit, modal, jobs, running, newChat} = useApp()
  const {t} = useI18n()
  const [renaming, rename] = useState<NamedItem>()
  const [deletingChat, setDeletingChat] = useState<SoloChat>()
  const {menu, copy} = useSidebarMenu()
  const statuses = new Map(jobs.rows.map(({r,t,status}) => [t,
    t.talk.active?'运行中':status==='等待依赖'?status:threadStatus(t.talk,running,r.paused)||(status==='可执行'?t.phase:status)]))
  const chatTitle = (chat: SoloChat) => chat.untitled ? t('sidebar.untitled') : chat.title
  const toggleChats = () => edit(() => {w.hideChats = !w.hideChats})
  const addRequest = () => modal('newRequest')
  const foldAll = (folded: boolean) => edit(() => {
    for (const request of w.requests) request.folded = folded
  })
  return <aside id="workspace-sidebar" className="workspace-sidebar" aria-label={t('sidebar.label')}>
    <div className="sidebar-tree-scroll" onScroll={event => {
      event.currentTarget.querySelector<HTMLElement>('.project-links:popover-open')?.hidePopover()
    }}>
      <section className="sidebar-chats" aria-label={t('sidebar.chats')}>
        <div className="row sectionTitle" {...menu(t('sidebar.chats'), () => [
          {label: t('sidebar.newChat'), icon: Plus, run: newChat},
          {label: t(w.hideChats ? 'sidebar.expandChats' : 'sidebar.collapseChats'), icon: w.hideChats ? ChevronDown : ChevronRight, run: toggleChats}
        ])}>
          <button className="line" aria-expanded={!w.hideChats} onClick={toggleChats}><Arrow open={!w.hideChats}/><span>{t('sidebar.chats')}</span></button>
          <button aria-label={t('sidebar.newChat')} title={t('sidebar.newChat')} onClick={newChat}><Plus aria-hidden="true"/></button>
        </div>
        {!w.hideChats && (w.chats.length ? <div className="recent">{w.chats.map((chat, index) => <div className={'sidebar-chat-row' + (w.chat === index ? ' active' : '')} key={index}
          {...menu(chatTitle(chat), row => [
            {label: t('sidebar.openChat'), icon: MessageSquare, run: () => edit(() => {w.chat = index})},
            {label: t('sidebar.manageProjects'), icon: Link2, run: () => showProjects(row)},
            {label: t('sidebar.renameChat'), icon: Pencil, separate: true, run: () => rename(chat)},
            copy(t('sidebar.copyChat'), chatTitle(chat)),
            {label: t('sidebar.deleteChat'), icon: Trash2, separate: true, run: () => setDeletingChat(chat)}
          ])}>
          <button className="line" aria-current={w.chat === index ? 'true' : undefined} title={chatTitle(chat)}
            onClick={() => edit(() => {w.chat = index})}><MessageSquare aria-hidden="true"/><span>{chatTitle(chat)}</span><Status text={threadStatus(chat, running)}/></button>
          <ProjectLinks target={chat}/>
        </div>)}</div> : <p className="muted">{t('sidebar.noChats')}</p>)}
      </section>
      <div className="row sectionTitle sidebar-requests-title" {...menu(t('sidebar.requirements'), () => [
        {label: t('sidebar.newRequirement'), icon: Plus, run: addRequest},
        w.requests.some(r => r.folded) && {label: t('sidebar.expandAll'), icon: ChevronDown, run: () => foldAll(false)},
        w.requests.some(r => !r.folded) && {label: t('sidebar.collapseAll'), icon: ChevronRight, run: () => foldAll(true)}
      ])}><ListTree aria-hidden="true"/><span>{t('sidebar.requirements')}</span><button aria-label={t('sidebar.newRequirement')} title={t('sidebar.newRequirement')} onClick={addRequest}><Plus aria-hidden="true"/></button></div>
      {w.requests.map((request, index) => <RequestTree key={index} request={request} index={index} statuses={statuses} rename={rename}/>)}
    </div>
    <SidebarStatus rename={rename}/>
    {renaming && <RenameDialog item={renaming} close={() => rename(undefined)}/>}
    {deletingChat && <DeleteChat chat={deletingChat} close={() => setDeletingChat(undefined)}/>}
  </aside>
}

