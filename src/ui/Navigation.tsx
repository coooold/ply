import {useLayoutEffect, useRef, useState, type DragEvent, type ReactNode} from 'react'
import {ArrowLeft, Check, ChevronDown, ChevronRight, Circle, CircleDot, GitBranch, GitFork, Trash2, Inbox, Link2, ListTree, LoaderCircle, MessageSquare, Pause, Pencil, Play, Plus, Settings2} from 'lucide-react'
import {label, openTask, thread, type Request, type SoloChat, type Task, type Thread} from '../domain/workflow.ts'
import {openTaskSession} from '../domain/sessionEditor.ts'
import {inbox,visit} from '../domain/taskRuns.ts'
import {flowOf} from '../domain/requestFlow.ts'
import {nodeReached} from '../domain/flowDefinition.ts'
import {movePlanTask, planChildrenByParent, removePlanTask} from '../domain/planTree.ts'
import {requestScope} from '../domain/directories.ts'
import {useApp, type LiveJob} from './context'
import {ProjectLinks} from './ProjectLinks'
import {useSidebarMenu} from './SidebarMenu'
import './navigation.css'

type NamedItem = SoloChat | Request | Task
type Rename = (item: NamedItem) => void

function RenameDialog({item, close}: {item: NamedItem, close: () => void}) {
  const {w, edit} = useApp()
  const ref = useRef<HTMLDialogElement>(null)
  const kind = 'tasks' in item ? '需求' : 'name' in item ? '任务' : '会话'
  const [value, setValue] = useState('name' in item ? item.name : item.title)
  const name = value.trim()
  const duplicate = 'tasks' in item && w.requests.some(request => request !== item && request.title === name)
  useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    dialog.querySelector('input')?.select()
    return () => dialog.close()
  }, [])
  return <dialog ref={ref} className="sidebar-rename" aria-label={'重命名' + kind} onCancel={close}>
    <form onSubmit={event => {
      event.preventDefault()
      if (name && !duplicate && edit(() => {
        if ('name' in item) item.name = name
        else item.title = name
      })) close()
    }}>
      <label>{kind}名称<input className="input" required maxLength={100} value={value} onChange={event => setValue(event.target.value)}/></label>
      {duplicate && <p role="alert" className="amber">已有同名需求，请换一个名称。</p>}
      <div className="row bottom">
        <button type="button" className="btn" onClick={close}>取消</button>
        <button className="primary" disabled={!name || duplicate}>保存</button>
      </div>
    </form>
  </dialog>
}

function showProjects(row: HTMLElement) {
  row.querySelector<HTMLElement>('.project-links')?.showPopover()
}

function useTaskMenu(rename: Rename) {
  const {menu, copy} = useSidebarMenu()
  const {w, edit, modal} = useApp()
  return (index: number, task: Task, plan?: Request) => menu(label(task), () => [
    {label: '打开任务', icon: MessageSquare, run: () => edit(() => openTaskSession(w, index, task))},
    ...task.deps.flatMap(id => {
      const parent = w.requests[index].tasks.find(t => t.id === id)
      return parent ? [{label: '打开前置任务 T' + id, icon: GitFork, run: () => edit(() => openTaskSession(w, index, parent))}] : []
    }),
    plan && {label: '在下方添加任务', icon: Plus, separate: true,
      run: () => modal({kind: 'newTask', request: plan, placement: {target: task, position: 'after'}})},
    plan && {label: '添加子任务', icon: ListTree,
      run: () => modal({kind: 'newTask', request: plan, placement: {target: task, position: 'inside'}})},
    {label: '重命名任务', icon: Pencil, separate: true, run: () => rename(task)},
    copy('复制任务名称', task.name),
    copy('复制任务编号', 'T' + task.id),
    plan && {label: '删除任务', icon: Trash2, separate: true, run: () => edit(() => removePlanTask(plan, task))}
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
  if (!text) return null
  return <small className={'sidebar-thread-state ' + (text === '运行中' ? 'blue' : 'amber')}>{text}</small>
}

function Arrow({open}: {open: boolean}) {
  return open ? <ChevronDown aria-hidden="true"/> : <ChevronRight aria-hidden="true"/>
}

const nodeStates = {
  running: {label: '运行中', icon: LoaderCircle},
  complete: {label: '已完成', icon: Check},
  paused: {label: '已暂停', icon: Pause},
  current: {label: '当前', icon: CircleDot},
  pending: {label: '待执行', icon: Circle}
}

function RequestFlow({request, active, children}: {request: Request, active: boolean, children: ReactNode}) {
  const {running, showNode, openNode, modal} = useApp()
  const flow = flowOf(request)
  const plan = flow.definition.nodes.find(node => node.id === 'plan') ??
    flow.definition.nodes.find(node => node.tools?.includes('create_tasks'))
  const add = <button className="sidebar-icon sidebar-plan-add" onClick={() => modal({kind: 'newTask', request})}
    title="新建任务" aria-label="新建任务"><Plus aria-hidden="true"/></button>
  return <ol className="sidebar-flow" aria-label={request.title + '的节点'}>
    {flow.definition.nodes.map(node => {
      const reached = nodeReached(flow, node.id)
      const selected = active && request.activeNode === node.id
      const current = flow.current === node.id
      const executing = running.some(job => job.channel === flow.sessions[node.id])
      const state = executing ? 'running' : Object.hasOwn(flow.results, node.id) ? 'complete' :
        current ? (request.paused ? 'paused' : 'current') : 'pending'
      const {label: status, icon: Marker} = nodeStates[state]
      const executeLabel = '执行' + node.title
      return <li className="sidebar-flow-row" key={node.id} data-node-id={node.id} data-state={state} data-selected={selected || undefined}>
        <div className="sidebar-flow-line">
          <button className="line sidebar-flow-node" disabled={!reached} aria-label={node.title} aria-description={status}
            aria-current={selected ? 'true' : undefined} title={node.title + ' · ' + status} onClick={() => showNode(request, node.id)}>
            <Marker aria-hidden="true"/><span>{node.title}</span><small>{status}</small>
          </button>
          {node === plan && add}
          <button className="sidebar-icon sidebar-flow-run" disabled={!reached} onClick={() => openNode(request, node.id)}
            aria-label={executeLabel} title={executeLabel}><Play aria-hidden="true"/></button>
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
  const {w, edit, modal} = useApp()
  const taskMenu = useTaskMenu(rename)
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

  function taskRow(task: Task, depth: number): ReactNode {
    const status = statuses.get(task)
    const active = task === current
    const nested = children.get(task.id)
    const key = 'plan:' + task.id
    const expanded = !collapsed.has(key)
    const toggleTitle = (expanded ? '收起' : '展开') + ' T' + task.id
    const detail = [label(task), task.talk.agent]
    if (status) detail.push(status)
    if (task.deps.length) detail.push('前置 ' + task.deps.map(id => 'T' + id).join('、'))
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
        <button className="sidebar-icon sidebar-task-add" title="在下方添加任务" aria-label="在下方添加任务"
          onClick={() => modal({kind: 'newTask', request, placement: {target: task, position: 'after'}})}><Plus aria-hidden="true"/></button>
      </div>
      {nested && expanded && <ul>{nested.map(child => taskRow(child, depth + 1))}</ul>}
    </li>
  }

  const roots = children.get(undefined)
  return roots ? <ul className="sidebar-task-tree" aria-label="开发任务">{roots.map(task => taskRow(task, 0))}</ul> : null
}

function RequestTree({request, index, statuses, rename}: {request: Request, index: number, statuses: Map<Task, string>, rename: Rename}) {
  const {w, r, t, edit, running,enqueuePlan} = useApp()
  const {menu} = useSidebarMenu()
  const active = w.chat < 0 && request === r
  const open = !request.folded
  const paused = request.paused
  function selectRequest() {
    request.folded = false
    delete request.activeNode
    const task = request.tasks.find(item => item.id === request.selected) ?? request.tasks[0]
    if (task) openTask(w, index, task)
    else {
      w.active = index
      w.chat = -1
    }
  }
  const toggle = () => edit(() => {request.folded = open})
  const togglePause = () => edit(() => {request.paused = !paused})
  const planning = running.some(job => job.channel === request.talk)
  return <section className="request sidebar-request">
    <div className="sidebar-request-header" {...menu(request.title, row => [
      {label: '工作空间配置', icon: Settings2, run: () => showProjects(row)},
      request.tasks.some(item=>item.kind==='开发') && {label:'按依赖执行',icon:Play,run:()=>enqueuePlan(request)},
      !planning && {label: paused ? '恢复需求' : '暂停需求', icon: paused ? Play : Pause, run: togglePause},
      !planning && {label: '重命名需求', icon: Pencil, run: () => rename(request)}
    ])}>
      <button className="sidebar-icon sidebar-request-caret" aria-expanded={open} aria-label={(open ? '收起 ' : '展开 ') + request.title}
        title={(open ? '收起 ' : '展开 ') + request.title} onClick={toggle}><Arrow open={open}/></button>
      <button className={'line req' + (active ? ' current-request' : '')} title={request.title}
        onClick={() => edit(selectRequest)}>
        <span>{request.title}</span>
        {paused && !open && <Status text="已暂停"/>}
      </button>
      <ProjectLinks target={request}/>
      {paused && <button className="sidebar-icon amber" onClick={togglePause}
        aria-label="恢复需求" title={'恢复 ' + request.title}><Play aria-hidden="true"/></button>}
    </div>
    {open && <RequestFlow request={request} active={active}>
      <PlanTree request={request} index={index} current={active && !request.activeNode ? t : undefined} statuses={statuses} rename={rename}/>
    </RequestFlow>}
  </section>
}

function SidebarStatus({pending}: {pending: number}) {
  const {w, r, t, projects, running, edit, modal} = useApp()
  const {menu, copy} = useSidebarMenu()
  const task = w.chat < 0 && r ? t : undefined
  const file = task?.files[typeof task.view === 'number' ? task.view : 0]
  const primary = w.chats[w.chat]?.projects?.[0] ?? (w.chat < 0 && r ? requestScope(r)[0] : undefined)
  const expected = task && r.gitFlow?.workspaces[0]?.branch
  const actual = projects.find(project => project.root === primary?.root)?.branch
  const mismatch = expected && actual && expected !== actual
  const branch = [primary?.name, mismatch ? '需切换到 '+expected : actual || expected || file?.branch].filter(Boolean).join(' · ')
  function showInbox() {
    edit(() => {w.panel = '收件箱'; w.hideInbox = false})
    document.getElementById('workspace-inbox-toggle')?.focus()
  }
  const branchName = actual || expected || file?.branch
  return <footer className="sidebar-status" aria-label="工作区状态" {...menu('工作区状态', () => [
    {label: '查看运行队列', icon: Play, run: () => modal('queue')},
    {label: '打开收件箱', icon: Inbox, run: showInbox},
    {label: '设置', icon: Settings2, run: () => modal('settings')},
    branchName ? copy('复制分支名称', branchName) : copy('复制工作区名称', w.settings.workspace),
    primary?.root ? copy('复制项目路径', primary.root) : false
  ])}>
    <div className="row">
      {branch && <GitBranch aria-hidden="true"/>}
      <span className={mismatch?'amber':''} title={mismatch?'当前为 '+actual+'。右键点击需求，在「工作空间配置」中切换到 '+expected:branch || w.settings.workspace}>{branch || w.settings.workspace}</span>
    </div>
    <div className="row">
      <button title="正在运行的 Agent" aria-label="正在运行的 Agent" onClick={() => modal('queue')}><Play/>运行 {running.filter(job => !job.readingLink).length} / {w.limit}</button>
      <button className={pending ? 'amber' : ''} onClick={showInbox}><Inbox/>{pending} 待处理</button>
      <button title="设置 (⌘ / Ctrl + ,)" aria-label="设置" onClick={() => modal('settings')}><Settings2/></button>
    </div>
  </footer>
}

export function Navigation() {
  const {w, edit, modal, jobs, running,showChanges} = useApp()
  const [renaming, rename] = useState<NamedItem>()
  const {menu, copy} = useSidebarMenu()
  const taskMenu = useTaskMenu(rename)
  const openInbox = !w.hideInbox
  const statuses = new Map(jobs.rows.map(({r,t,status}) => [t,
    t.talk.active?'运行中':status==='等待依赖'?status:threadStatus(t.talk,running,r.paused)||(status==='可执行'?t.phase:status)]))
  const pending=inbox(w)
  function openItem(item:typeof pending[number]){
    edit(()=>visit(w,item))
    showChanges(item.task&&['待反馈','变更待核对','待审查'].includes(item.reason)&&item.task.kind!=='设计'?item.task:undefined)
  }
  const toggleInbox = () => edit(() => {w.hideInbox = openInbox})
  const toggleChats = () => edit(() => {w.hideChats = !w.hideChats})
  const addChat = () => edit(() => {
    w.chats.unshift({...thread(w.settings.chat), title: '新会话'})
    w.chat = 0
    w.hideChats = false
  })
  const addRequest = () => modal('newRequest')
  const returnHome = () => edit(() => {w.chat = -1})
  const foldAll = (folded: boolean) => edit(() => {
    for (const request of w.requests) request.folded = folded
  })
  return <aside className="workspace-sidebar" aria-label="会话、需求与任务">
    <div className="sidebar-tree-scroll" onScroll={event => {
      event.currentTarget.querySelector<HTMLElement>('.project-links:popover-open')?.hidePopover()
    }}>
      <section className="sidebar-chats" aria-label="独立会话">
        <div className="row sectionTitle" {...menu('独立会话', () => [
          {label: '新建会话', icon: Plus, run: addChat},
          {label: w.hideChats ? '展开会话' : '收起会话', icon: w.hideChats ? ChevronDown : ChevronRight, run: toggleChats}
        ])}>
          <button className="line" aria-expanded={!w.hideChats} onClick={toggleChats}><Arrow open={!w.hideChats}/><span>独立会话</span></button>
          <button aria-label="新建会话" title="新建会话" onClick={addChat}><Plus aria-hidden="true"/></button>
        </div>
        {!w.hideChats && (w.chats.length ? <div className="recent">{w.chats.map((chat, index) => <div className={'sidebar-chat-row' + (w.chat === index ? ' active' : '')} key={index}
          {...menu(chat.title, row => [
            {label: '打开会话', icon: MessageSquare, run: () => edit(() => {w.chat = index})},
            {label: '管理关联项目', icon: Link2, run: () => showProjects(row)},
            {label: '重命名会话', icon: Pencil, separate: true, run: () => rename(chat)},
            copy('复制会话名称', chat.title)
          ])}>
          <button className="line" aria-current={w.chat === index ? 'true' : undefined} title={chat.title}
            onClick={() => edit(() => {w.chat = index})}><MessageSquare aria-hidden="true"/><span>{chat.title}</span><Status text={threadStatus(chat, running)}/></button>
          <ProjectLinks target={chat}/>
        </div>)}</div> : <p className="muted">暂无独立会话</p>)}
      </section>
      <div className="row sectionTitle sidebar-requests-title" {...menu('需求', () => [
        {label: '新建需求', icon: Plus, run: addRequest},
        w.requests.some(r => r.folded) && {label: '展开全部需求', icon: ChevronDown, run: () => foldAll(false)},
        w.requests.some(r => !r.folded) && {label: '收起全部需求', icon: ChevronRight, run: () => foldAll(true)}
      ])}><ListTree aria-hidden="true"/><span>需求</span><button aria-label="新建需求" title="新建需求" onClick={addRequest}><Plus aria-hidden="true"/></button></div>
      {w.chat >= 0 && !w.requests.length && <button className="line sidebar-return" onClick={returnHome}
        {...menu('工作区', () => [{label: '返回工作区', icon: ArrowLeft, run: returnHome}, {label: '新建需求', icon: Plus, run: addRequest}])}>
        <ArrowLeft aria-hidden="true"/><span>返回工作区</span></button>}
      {w.requests.map((request, index) => <RequestTree key={index} request={request} index={index} statuses={statuses} rename={rename}/>)}
    </div>
    <section className="sidebar-inbox">
      <button id="workspace-inbox-toggle" className="line sectionTitle" aria-expanded={openInbox} aria-controls={openInbox ? 'workspace-inbox-items' : undefined}
        onClick={toggleInbox} {...menu('收件箱', () => [
          {label: openInbox ? '收起收件箱' : '展开收件箱', icon: openInbox ? ChevronRight : ChevronDown, run: toggleInbox},
          pending.length > 0 && {label: '打开首个待办', icon: Inbox, run: () => openItem(pending[0])}
        ])}>
        <Arrow open={openInbox}/><span>收件箱</span><small className={pending.length ? 'amber' : ''}>{pending.length}</small>
      </button>
      {openInbox && <div id="workspace-inbox-items" className="pending">
        {pending.map((item,index) => <button className="todo" key={index} title={[item.request?.title,item.title,item.reason].filter(Boolean).join(' · ')}
          {...(item.task?taskMenu(w.requests.indexOf(item.request!),item.task):{})}
          onClick={()=>openItem(item)}><span className="row"><span>{item.title}</span><small className="amber">{item.reason}</small></span>
          <small>{item.request?.title||'独立会话'}</small></button>)}
        {!pending.length && <p className="muted">暂无待处理事项</p>}
      </div>}
    </section>
    <SidebarStatus pending={pending.length}/>
    {renaming && <RenameDialog item={renaming} close={() => rename(undefined)}/>}
  </aside>
}

