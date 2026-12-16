import {createI18n,errorText} from '../i18n/messages.ts'
import {checkWriter} from './documents.ts'
import {conversationOptions} from './agents.ts'
import {acceptManually,canAcceptManually,discardDraft,advance,affected,manualAcceptance,needsProjectTests,checks,incomplete,changed,done,get,label,reject,release,schedule,take,waiting,type Request,type Workspace,type Task,type TaskDecision,type Thread} from './workflow.ts'

const normalize=(input:string)=>input.trim().replace(/[。！!]+$/,'').replace(/^(?:请帮我|请|帮我)/,'').trim()
export function confirmsEdit(input:string,type:NonNullable<Thread['pending']>['type']){
  const reply=normalize(input).replace(/[。.！!]+$/,'').trim()
  if(/^(?:确认|确定|同意|确认执行|(?:please |i |yes,? (?:i )?)?confirm|i agree)$/i.test(reply))return true
  return type==='release'?
    /^(?:确认提交|确认修订|确认交还|确认并送审|(?:i )?confirm (?:the )?(?:release|handoff))$/i.test(reply):
    /^(?:确认放弃|(?:i )?confirm (?:the )?discard)$/i.test(reply)
}
export function confirmsAcceptance(input:string){
  const reply=normalize(input).replace(/[。.！!]+$/,'').trim()
  return /^(?:(?:我)?(?:确认|授权|同意)验收(?:(?:此|该|这个|当前)(?:任务|版本))?(?:通过)?|验收通过|验收(?:此|该|这个|当前)?(?:任务|版本)|(?:please |i )?(?:confirm acceptance|accept (?:(?:this|the|current|the current) task|(?:this|the current|current) version)|authorize acceptance of (?:this task|this version|the current version)))$/i.test(reply)
}

export function taskDecision(task:Task,input:string):TaskDecision|undefined{
  const {rev,phase}=task
  const reply=normalize(input).replace(/[。.！!]+$/,'').trim()
  if(phase==='审查'&&/^(?:(?:确认)?(?:审查)?通过并提交(?:当前任务(?:的(?:未提交)?(?:代码)?变更)?)?|(?:please )?(?:pass|approve)(?: (?:(?:this|the) )?review)? and commit(?: (?:this|the current) task(?:'s (?:uncommitted )?changes)?)?)$/i.test(reply))
    return {rev,phase,action:'pass_review_and_commit'}
  if(phase==='审查'&&/^(?:审查通过|确认审查通过|review passed|(?:please )?(?:pass|approve) (?:this|the) review|(?:please )?mark (?:this|the) review as passed)$/i.test(reply))
    return {rev,phase,action:'pass_review'}
  if(phase==='测试'&&task.review===rev){
    const evidence=input.trim().match(/^(?:(?:请)?测试通过|(?:external )?tests passed|(?:please )?record (?:these |the )?(?:external )?passing test results)\s*[：:]\s*([\s\S]+)$/i)?.[1]
    if(evidence?.trim())return {rev,phase,action:'record_test',evidence}
  }
  if(canAcceptManually(phase)&&confirmsAcceptance(input))
    return {rev,phase,action:'accept'}
  if(['审查','测试','验收'].includes(phase)&&
    /^(?:退回(?:修改)?(?:$|[\s，,：:]+[^?？]+$)|(?:please )?(?:return this task for changes|reject this task)(?:$|[。.!！：:]\s*[^?？]+$))/i.test(reply))
    return {rev,phase,action:'reject'}
}
const createRequest=/^(?:请帮我|请|帮我)?(?:创建|新建)需求(?:\s+|[：:])([\s\S]+)$/
const commands={
  help:/^(帮助|能做什么|\/help|操作示例)$/,
  cancel:/^(取消|取消操作|算了|继续编辑|不要)$/,
  schedule:/^(暂停|暂停本需求|暂停需求|暂停调度|恢复|恢复需求|恢复本需求|继续调度|恢复调度)$/,
  navigation:/^(?:(?:打开)?需求对话|切换到需求(?:对话)?|返回(?:需求|工作区|任务(?:对话)?)|(?:打开|查看|切换到|去|返回)\s*[Tt]\d+)$/,
  add:/^(?:新建|创建|添加)任务\s+(.+)$/,
  diff:/^(查看变更|打开变更|看差异|查看差异|变更|diff)$/i,
  report:/^(测试报告|查看测试报告|打开测试报告)$/,
  take:/^(接管|接管编辑|接管这个任务|我要接管|编辑|修订|我要编辑|修改文件|接管当前任务)$/,
  discard:/^(放弃|放弃编辑|放弃草稿|撤销草稿)$/,
  handoff:/^(交还|交还并送审|交还并提交|交还给\s*Agent|提交修订|结束接管|送审|提交审查)$/i,
  reject:/^退回(?:修改)?[\s，,：:]+(.+)$/s,
  rejection:/^退回(修改)?$/,
  manualTest:/^测试通过[\s，,：:]+(.+)$/s,
  review:/^审查通过$/,
  test:/^(运行测试|测试通过)$/,
  accept:/^(确认验收|验收通过)$/,
}
const workspaceStatus=/^(?:(?:查看|检查|核对)\s*)?(?:(?:当前)?(?:需求|任务|[Tt]\d+)\s*)?(?:进度|状态|检查项|测试范围|测试内容|验证范围|测什么|下一步|阻塞|等待)(?:[？?]|(?:是|有)?什么[？?]?|有哪些[？?]?|怎么样[？?]?)?$/

export function workspaceInput(text:string,solo:boolean){
  const cmd=normalize(text)
  return createRequest.test(text.trim())||(!solo&&(workspaceStatus.test(cmd)||Object.values(commands).some(pattern=>pattern.test(cmd))))
}

export const newRequestInput=(text:string)=>text.trim().match(createRequest)

export function hint(_w:Workspace,r:Request,t:Task){
  if(t.draft)return '编辑后说“交还并送审”，也可以说“放弃草稿”。'
  const deps=waiting(r,t)
  if(deps.length)return '等待 '+deps.map(label).join('、')+' 验收。可在左侧任务树查看前置任务。'
  if(r.paused)return '当前需求已暂停。说“恢复需求”继续。'
  if(!t.files.length)return '打开项目文件后，可以请 Agent 接管当前任务的编辑。'
  if(incomplete(t))return '方案尚有待补充的内容。说“接管编辑”补齐文档后再送审。'
  if(done(t))return '当前版本已验收。输入“修订”可建立独立草稿。'
  return {'设计':'说“接管编辑”完善方案，完成后可提交审查。','开发':'可以说“接管编辑”或“提交审查”。',
    '审查':'核对变更后说“审查通过”，或“退回修改”并说明原因。',
    '测试':needsProjectTests(t)?'请让 Agent 运行当前 Git 项目的测试。':'请实际验证后向 Agent 提供测试项目和结果。',
    '验收':'请核对测试报告，再回复“确认验收”或“退回 修改原因”。','已验收':''}[t.phase]
}
function answer(w:Workspace,r:Request,task:Task,cmd:string){
  const jobs=schedule(w)
  const row=jobs.rows.find(x=>x.t===task)!
  const title=label(task)+' · v'+task.rev+' · '+row.status+'\n'
  if(/检查项|测试范围|测试内容|测什么|验证范围/.test(cmd))return title+checks(task).map(x=>'• '+x).join('\n')
  if(task.draft){
    const names=task.files.filter((f,i)=>task.draft![i]!==f.text).map(f=>f.path)
    return title+(names.length?'已修改 '+names.join('、')+'，交还后需要重新送审。':'尚未修改，交还后保留原进度。')
  }
  if(done(task))return title+(manualAcceptance(task)?'当前版本已由用户授权验收。':'已通过审查。')+(task.evidence??'')
  return title+conversationOptions(task.talk).agent+' · '+task.phase+'。'+hint(w,r,task)
}
const help='可以请 Agent 查看进度和变更、接管编辑、交还并送审、运行项目测试或确认验收。独立文件可登记实际验证结果。'
function signature(r:Request,up:Task){
  return JSON.stringify(affected(r,up).map(x=>[x.id,x.rev,x.phase]))
}
export function preview(r:Request,t:Task,channel:Thread){
  const p=channel.pending
  if(p?.type==='release'&&p.id===t.id&&p.rev===t.rev&&t.draft&&p.draft===JSON.stringify(t.draft)&&p.scope===signature(r,t))
    return t.files.map((f,i)=>({t,f,after:t.draft![i]})).filter(e=>e.f.text!==e.after)
  return []
}
export function send(w:Workspace,text:string){
  if(w.chat>=0)return
  const r=w.requests[w.active],t=r&&get(r,r.selected)
  if(!t)return
  const input=text.trim()
  if(!input)return
  t.talk.messages.push({from:'我',text:input});t.talk.draft=''
  decideTask(w,r,t,input)
}

export function decideTask(w:Workspace,r:Request,t:Task,input:string){
  const {t:tr}=createI18n(w.settings?.locale)
  const c=t.talk
  const say=(msg:string)=>{c.messages.push({from:'系统',text:msg})}
  const cmd=normalize(input)
  try{
    if(commands.help.test(cmd))return say(help+'\n说“导入文件”预览文件副本，或说“另存文件”保存当前内容。')
    if(commands.cancel.test(cmd)){
      delete c.pending
      return say(tr('chat.tool.cancel'))
    }
    if(/[?？]/.test(cmd)||/^(如何|怎么|能不能|是否)/.test(cmd))return say(answer(w,r,t,cmd))
    if(c.pending){
      const p=c.pending
      if(!confirmsEdit(input,p.type))
        return say(tr('chat.tool.pending'))
      if(p.rev!==t.rev||p.id!==t.id){delete c.pending;return say(tr('chat.tool.version'))}
      if(p.scope&&p.scope!==signature(r,t)){delete c.pending;return say(tr('chat.tool.scope'))}
      if(p.draft!==JSON.stringify(t.draft)){delete c.pending;return say(tr('chat.tool.draft'))}
      if(p.type==='release'){
        release(r,t,true);say(tr('chat.tool.released',{version:t.rev}))
      }else{
        discardDraft(t);say(tr('chat.tool.discarded'))
      }
      delete c.pending
      return
    }
    if(commands.schedule.test(cmd)){
      r.paused=cmd.startsWith('暂停')
      return say(r.paused?'本需求已暂停。草稿仍可编辑。':'已按前置条件恢复调度。')
    }
    if(commands.navigation.test(cmd))return say('请在左侧任务树选择任务，或用全局搜索定位。')
    if(commands.add.test(cmd))return say('请点击左侧「开发计划拆解」旁的「新建任务」，填写任务名称并选择执行者。')
    if(/进度|状态|为什么|如何|等待|卡住|下一步|阻塞|检查项|测试范围|测试内容|测什么|验证范围/.test(cmd)&&!cmd.startsWith('退回')&&!cmd.startsWith('测试通过'))return say(answer(w,r,t,cmd))
    if(commands.diff.test(cmd)){t.view='diff';return say('已打开当前任务的变更。')}
    if(commands.report.test(cmd)){t.view='test';return say('已打开当前版本的测试报告。')}
    if(commands.take.test(cmd)){
      checkWriter(w,t,r)
      take(r,t)
      return say(tr('chat.tool.take'))
    }
    if(commands.discard.test(cmd)&&t.draft){
      c.pending={id:t.id,rev:t.rev,type:'discard',draft:JSON.stringify(t.draft)}
      return say(tr('chat.tool.discard'))
    }
    const handoff=commands.handoff.test(cmd)
    if(handoff&&t.draft&&!changed(t)){release(r,t);return say(tr('chat.tool.unchanged'))}
    if(handoff&&t.draft&&incomplete(t,t.draft))return say(tr('chat.tool.incomplete'))
    if(handoff&&t.draft){
      const scope=affected(r,t),locked=scope.find(x=>x.draft&&x!==t)
      if(locked)return say(tr('chat.tool.locked',{task:label(locked)}))
      const old=scope.filter(done).map(label),down=scope.filter(x=>x!==t).map(label)
      c.pending={id:t.id,rev:t.rev,type:'release',draft:JSON.stringify(t.draft),scope:signature(r,t)}
      const joiner=w.settings?.locale==='en-US'?', ':'、'
      const files=t.files.filter((f,i)=>f.text!==t.draft![i]).map(f=>t.root+'/'+f.path)
      return say([
        t.root&&tr('chat.tool.writeBack',{files:files.join(joiner)}),
        tr('chat.tool.preview',{task:label(t),version:t.rev+1}),
        old.length>0&&tr('chat.tool.invalidated',{tasks:old.join(joiner)}),
        down.length>0&&tr('chat.tool.waiting',{tasks:down.join(joiner)}),
        tr('chat.tool.confirm')
      ].filter(Boolean).join('\n'))
    }
    const back=cmd.match(commands.reject)
    if(back){reject(r,t,back[1]);return say(tr('chat.tool.rejected',{reason:back[1]}))}
    if(commands.rejection.test(cmd))return say('请用“退回 原因”说明需要修复的问题。')
    const decision=taskDecision(t,input)
    if(decision?.action==='accept'){
      acceptManually(r,t,decision)
      return say(label(t)+' · v'+t.rev+' · '+t.phase+'。'+hint(w,r,t))
    }
    const result=cmd.match(commands.manualTest)
    const next=/^(提交审查|送审)$/.test(cmd)?'提交':commands.review.test(cmd)?'审查':
      result||commands.test.test(cmd)?'测试':commands.accept.test(cmd)?'验收':null
    if(next){
      if(next!==(t.phase==='设计'||t.phase==='开发'?'提交':t.phase))return say('当前阶段为'+t.phase+'。'+hint(w,r,t))
      if(next==='测试'&&(needsProjectTests(t)||!result))return say(hint(w,r,t))
      advance(r,t,result?.[1]||'')
      return say(label(t)+' · v'+t.rev+' · '+t.phase+'。'+hint(w,r,t))
    }
    say('已记录，文件和进度保持不变。'+hint(w,r,t))
  }catch(e){
    delete c.pending
    say(errorText(e,tr))
  }
}
