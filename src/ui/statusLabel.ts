import type {I18n, MessageKey} from '../i18n/index.ts'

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
  方案生成异常: 'sidebar.state.planError',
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
