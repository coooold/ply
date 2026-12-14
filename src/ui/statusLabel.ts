import type {I18n, MessageKey} from '../i18n/index.ts'
import {nodeTitle} from '../domain/flowDefinition.ts'
import {blocked,type Target} from '../domain/taskRuns.ts'
import type {Request,Thread} from '../domain/workflow.ts'
import type {LiveJob} from './context'

const statusKeys: Partial<Record<string, MessageKey>> = {
  运行中: 'sidebar.state.running',
  已完成: 'sidebar.state.complete',
  已暂停: 'sidebar.state.paused',
  需求已暂停: 'sidebar.state.paused',
  排队中: 'sidebar.state.queued',
  草稿: 'sidebar.state.draft',
  失败: 'sidebar.state.failed',
  中断: 'sidebar.state.interrupted',
  已停止: 'sidebar.state.stopped',
  等待依赖: 'sidebar.state.dependencies',
  设计: 'sidebar.state.design',
  开发: 'sidebar.state.develop',
  审查: 'sidebar.state.review',
  修复: 'chat.repair',
  测试: 'sidebar.state.test',
  验收: 'sidebar.state.acceptance',
  已验收: 'sidebar.state.accepted',
  合并待处理: 'sidebar.state.merge',
  方案同步失败: 'sidebar.state.syncError',
  执行失败: 'sidebar.state.runFailed',
  执行中断: 'sidebar.state.runInterrupted',
  执行已停止: 'sidebar.state.runStopped',
  待回复: 'sidebar.state.awaitingReply',
  变更待核对: 'sidebar.state.checkChanges',
  人工接管: 'sidebar.state.takeover',
  待确认: 'sidebar.state.confirm',
  待验收: 'sidebar.state.awaitingAcceptance',
  待审查: 'sidebar.state.awaitingReview',
  测试失败: 'sidebar.state.testFailed',
  待测试: 'sidebar.state.awaitingTest',
  待反馈: 'sidebar.state.feedback',
  项目待关联: 'sidebar.state.linkProject',
  待执行: 'sidebar.state.pending'
}

export function statusLabel(text: string, t: I18n['t']) {
  const key = Object.hasOwn(statusKeys, text) ? statusKeys[text] : undefined
  return key ? t(key) : text
}

export function nodeConversation(request:Request,id:string,running:readonly LiveJob[],t:I18n['t']){
  const flow=request.flow!
  const node=flow.definition.nodes.find(node=>node.id===id)!
  const title=nodeTitle(flow.definition,node,t)
  const channel:Thread|undefined=flow.sessions[id]
  const active=channel&&running.find(job=>job.channel===channel)
  const current=flow.current===id
  const completed=Object.hasOwn(flow.results,id)
  const reason=current&&channel?blocked({request,channel,node:id,title},t):undefined
  const state: 'paused'|'running'|'complete'|'pending'|'held'|'awaitingReply'|'queued'|'blocked'|'current' =
    current&&request.paused?'paused':active?'running':completed?'complete':!current?'pending':
    channel?.hold?'held':channel?.awaitingReply?'awaitingReply':channel?.queue?.length?'queued':reason?'blocked':'current'
  const label=state==='held'||state==='blocked'?reason!:
    t(`sidebar.state.${state}`)
  return {title,channel,active,current,completed,reason,state,label}
}

export function targetTitle(target:Target,t:I18n['t']){
  const flow=target.request?.flow
  const node=flow?.definition.nodes.find(node=>node.id===target.node)
  return flow&&node?nodeTitle(flow.definition,node,t):target.solo?.untitled?t('sidebar.untitled'):target.title
}
