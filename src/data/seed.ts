import {defaults, done, needsProjectTests, passedRun, type ChatProject, type SoloChat, type Workspace} from '../domain/workflow.ts'
import {planningHistory} from '../domain/planning.ts'
import {createFlow, nodeReached, upgradePlanningDefinition} from '../domain/flowDefinition.ts'
import {resolveLocale} from '../i18n/registry.ts'

export function upgrade(workspace: Workspace) {
  const defaultSettings = defaults()
  workspace.settings = {...defaultSettings, ...workspace.settings}
  workspace.settings.locale = resolveLocale(workspace.settings.locale)
  const {editorTheme} = workspace.settings
  if (editorTheme !== 'dark' && editorTheme !== 'light') {
    workspace.settings.editorTheme = defaultSettings.editorTheme
  }
  delete (workspace.settings as {width?:number}).width
  const legacy: Workspace & {queue?: string[]} = workspace
  delete legacy.queue
  for (const chat of workspace.chats as (SoloChat & {project?:ChatProject})[]) {
    if (!chat.projects?.length && chat.project) chat.projects = [chat.project]
    delete chat.project
  }
  for (const request of workspace.requests) {
    request.flow??=createFlow()
    request.flow.definition=upgradePlanningDefinition(request.flow.definition)
    if (request.activeNode && !nodeReached(request.flow, request.activeNode)) delete request.activeNode
    delete (request as {overview?: boolean}).overview
    delete (request as {pendingPlanId?: string}).pendingPlanId
    for (const task of request.tasks) {
      if (!needsProjectTests(task) || !['验收', '已验收'].includes(task.phase) || passedRun(task)) continue
      if (done(task)) {
        if (task.legacyManualAcceptance === task.rev) continue
        task.legacyManualAcceptance = task.rev
        const source = '历史人工验收，未关联项目测试运行记录。'
        task.planningEvents = planningHistory(task).map(event => event.rev === task.rev && event.kind === '已验收'
          ? {...event, detail: [source, event.detail].filter(Boolean).join(' ')}
          : event)
        continue
      }
      const detail = '已保留历史人工测试记录，请先运行当前版本的项目测试，再确认验收。'
      const history = planningHistory(task).map(event => event.rev === task.rev && event.kind === '测试通过'
        ? {...event, detail: ['历史人工测试。', event.detail].filter(Boolean).join(' ')}
        : event)
      task.planningEvents = [...history, {kind: '阶段更新', rev: task.rev, detail}]
      task.phase = task.review === task.rev ? '测试' : '审查'
      task.view = 'test'
      delete task.test
      delete task.evidence
      delete task.accepted
      task.talk.messages.push({from: '系统', text: detail})
    }
  }
  return workspace
}

export function seed(): Workspace {
  return {
    schema: 1, mode: 'local', requests: [], active: 0, chat: -1, chats: [], limit: 6,
    panel: '需求与任务', hideChats: false, hideInbox: false, settings: defaults()
  }
}
