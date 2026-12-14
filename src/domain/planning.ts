import {manualAcceptance, taskReasonText, waiting, type Task, type Workspace} from './workflow.ts'

export type PlanningEvent = {
  rev: number
  kind: '阶段更新' | '人工接管' | '交还编辑' | '提交审查' | '审查通过' | '测试通过' | '已验收' | '已退回' | '版本失效'
  at?: string
  detail?: string
}

type Outcomes = Pick<Task, 'phase' | 'rev' | 'review' | 'test' | 'accepted' | 'manualAcceptance' | 'evidence' | 'reason'>
type Snapshot = Outcomes & {manual: boolean}
const manualAcceptanceDetail = '用户明确授权当前版本验收。'

function knownOutcomes(task: Outcomes): PlanningEvent[] {
  const events: PlanningEvent[] = []
  if (task.review === task.rev) events.push({kind: '审查通过', rev: task.rev})
  if (task.test === task.rev) events.push({kind: '测试通过', rev: task.rev, detail: task.evidence})
  if (task.accepted === task.rev) events.push({kind: '已验收', rev: task.rev,
    ...(manualAcceptance(task) ? {detail: manualAcceptanceDetail} : {})})
  if (task.reason) events.push({kind: '已退回', rev: task.rev, detail: taskReasonText(task.reason)})
  return events
}

export function planningHistory(task: Task): PlanningEvent[] {
  const events = task.planningEvents ?? []
  const inferred = knownOutcomes(task).filter(current => !events.some(event => event.rev === current.rev && event.kind === current.kind))
  return [...inferred, ...events]
}

/** Record changes to task execution and validation after a successful workspace edit. */
export function trackPlanning(workspace: Workspace, edit: () => void) {
  const previous = new Map<Task, Snapshot>()
  for (const request of workspace.requests) {
    for (const task of request.tasks) {
      const {phase, rev, review, test, accepted, manualAcceptance, evidence, reason} = task
      previous.set(task, {phase, rev, review, test, accepted, manualAcceptance, evidence, reason, manual: !!task.draft})
    }
  }
  edit()

  const at = new Date().toISOString()
  for (const request of workspace.requests) {
    for (const task of request.tasks) {
      const before = previous.get(task)
      if (!before) continue
      const draft = !!task.draft
      if (before.rev === task.rev && before.phase === task.phase && before.review === task.review && before.test === task.test && before.accepted === task.accepted && before.reason === task.reason && before.manual === draft) continue
      const history = task.planningEvents ??= []
      for (const event of knownOutcomes(before)) {
        if (!history.some(current => current.rev === event.rev && current.kind === event.kind)) history.push(event)
      }
      const add = (kind: PlanningEvent['kind'], detail?: string, rev = task.rev) =>
        history.push(detail === undefined ? {kind, rev, at} : {kind, rev, at, detail})

      if (task.rev !== before.rev) add('版本失效', '当前版本为 v' + task.rev, before.rev)
      if (draft !== before.manual) add(draft ? '人工接管' : '交还编辑')
      if (task.reason && (before.reason !== task.reason || before.rev !== task.rev)) add('已退回', taskReasonText(task.reason))
      if (task.review === task.rev && before.review !== task.review) add('审查通过')
      if (task.test === task.rev && before.test !== task.test) add('测试通过', task.evidence)
      if (task.accepted === task.rev && before.accepted !== task.accepted)
        add('已验收', manualAcceptance(task) ? manualAcceptanceDetail : undefined)
      if (task.phase === '审查' && (task.phase !== before.phase || task.rev !== before.rev) && task.review !== task.rev && !waiting(request, task).length) add('提交审查')
      if (task.phase === '开发' && task.phase !== before.phase && task.rev === before.rev) add('阶段更新', task.phase)
    }
  }
}
