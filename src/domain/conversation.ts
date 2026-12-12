import {checkWriter} from './documents.ts'
import {discardDraft,advance,affected,needsProjectTests,checks,incomplete,changed,done,get,label,reject,release,schedule,take,waiting,type Request,type Workspace,type Task,type Thread} from './workflow.ts'

const normalize=(input:string)=>input.trim().replace(/[。！!]+$/,'').replace(/^(?:请帮我|请|帮我)/,'').trim()
const createRequest=/^(?:请帮我|请|帮我)?(?:创建|新建)需求(?:\s+|[：:])([\s\S]+)$/
const commands={
  help:/^(帮助|能做什么|\/help|操作示例)$/,
  cancel:/^(取消|取消操作|算了|继续编辑|不要)$/,
  schedule:/^(暂停|暂停本需求|暂停需求|暂停调度|恢复|恢复需求|恢复本需求|继续调度|恢复调度)$/,
  navigation:/^(?:(?:打开)?需求对话|切换到需求(?:对话)?|返回(?:需求|工作区|任务(?:对话)?)|(?:打开|查看|切换到|去|返回)\s*[Tt]\d+)$/,
  add:/^(?:新建|创建|添加)任务\s+(.+)$/,
  diff:/^(查看变更|打开变更|看差异|查看差异|变更|diff)$/i,
  report:/^(测试报告|查看测试报告|打开测试报告)$/,
  agent:/^(?:切换到|切换为|交给|分配给)\s*(Codex|Claude)$/i,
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
  if(!t.files.length)return '打开项目文件后，点“接管编辑”开始修改。浏览文件时当前任务保持不变。'
  if(incomplete(t))return '方案尚有待补充的内容。说“接管编辑”补齐文档后再送审。'
  if(done(t))return '当前版本已验收。输入“修订”可建立独立草稿。'
  return {'设计':'说“接管编辑”完善方案，完成后可提交审查。','开发':'可以说“接管编辑”或“提交审查”。',
    '审查':'核对变更后说“审查通过”，或“退回修改”并说明原因。',
    '测试':needsProjectTests(t)?'请在任务工具栏选择测试运行器，运行当前 Git 项目的测试。':'请实际验证后回复“测试通过”并附上测试项目和结果。',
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
  if(done(task))return title+'已通过审查。'+task.evidence
  return title+task.talk.agent+' · '+task.phase+'。'+hint(w,r,task)
}
const help='可以说“进度”“查看变更”“接管编辑”“交还并送审”“提交审查”“审查通过”“确认验收”或“退回 原因”。\n在左侧需求标题旁可以暂停、恢复需求或新建任务。Git 绑定任务在工具栏运行项目测试，独立文件可人工登记验证结果。'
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
  const c=t?.talk
  const input=text.trim()
  if(!input||!c)return
  c.messages.push({from:'我',text:input});c.draft=''
  const say=(msg:string)=>{c.messages.push({from:'系统',text:msg})}
  const cmd=normalize(input)
  try{
    if(commands.help.test(cmd))return say(help+'\n说“导入文件”预览文件副本，或说“另存文件”保存当前内容。')
    if(commands.cancel.test(cmd)){
      delete c.pending
      return say('已取消，文件和进度保持不变。')
    }
    if(/[?？]/.test(cmd)||/^(如何|怎么|能不能|是否)/.test(cmd))return say(answer(w,r,t,cmd))
    if(c.pending){
      const p=c.pending
      if(!/^(确认|确定|同意|确认执行|确认提交|确认修订|确认交还|确认放弃|确认并送审)$/.test(cmd))
        return say('还有一项待确认，请回复“确认”或“取消”。')
      if(p.rev!==t.rev||p.id!==t.id){delete c.pending;return say('版本已变化，请重新发起操作。')}
      if(p.scope&&p.scope!==signature(r,t)){delete c.pending;return say('影响范围已变，请重新预览。')}
      if(p.draft!==JSON.stringify(t.draft)){delete c.pending;return say('草稿已有变化，请重新发起操作。')}
      if(p.type==='release'){
        release(r,t,true);say('已交还，v'+t.rev+' 进入审查。')
      }else{
        discardDraft(t);say('已放弃草稿，原版本保留。')
      }
      delete c.pending
      return
    }
    if(commands.schedule.test(cmd)){
      r.paused=cmd.startsWith('暂停')
      return say(r.paused?'本需求已暂停。草稿仍可编辑。':'已按前置条件恢复调度。')
    }
    if(commands.navigation.test(cmd))return say('请在左侧任务树选择任务，或用全局搜索定位。')
    if(commands.add.test(cmd))return say('请点击左侧需求标题旁的「新建任务」，选择项目和前置任务。')
    if(/进度|状态|为什么|如何|等待|卡住|下一步|阻塞|检查项|测试范围|测试内容|测什么|验证范围/.test(cmd)&&!cmd.startsWith('退回')&&!cmd.startsWith('测试通过'))return say(answer(w,r,t,cmd))
    if(commands.diff.test(cmd)){t.view='diff';return say('已打开当前任务的变更。')}
    if(commands.report.test(cmd)){t.view='test';return say('已打开当前版本的测试报告。')}
    const agent=cmd.match(commands.agent)
    if(agent){
      if(t.draft||done(t)||t.phase==='验收')return say('当前状态无法切换执行者。')
      c.agent=agent[1].toLowerCase()==='codex'?'Codex':'Claude'
      c.model=c.agent===r.talk.agent?r.talk.model:undefined
      return say('当前任务已分配给 '+c.agent+'。')
    }
    if(commands.take.test(cmd)){
      checkWriter(w,t)
      take(r,t)
      return say('已开放独立草稿，原版本保持不变。')
    }
    if(commands.discard.test(cmd)&&t.draft){
      c.pending={id:t.id,rev:t.rev,type:'discard',draft:JSON.stringify(t.draft)}
      return say('将丢弃本次编辑。请回复“确认”或“取消”。')
    }
    const handoff=commands.handoff.test(cmd)
    if(handoff&&t.draft&&!changed(t)){release(r,t);return say('已结束接管，版本和进度保持不变。')}
    if(handoff&&t.draft&&incomplete(t,t.draft))return say('请补齐文档中待补充的章节后再送审。')
    if(handoff&&t.draft){
      const scope=affected(r,t),locked=scope.find(x=>x.draft&&x!==t)
      if(locked)return say('请先交还 '+label(locked)+' 的草稿。')
      const old=scope.filter(done).map(label),down=scope.filter(x=>x!==t).map(label)
      c.pending={id:t.id,rev:t.rev,type:'release',draft:JSON.stringify(t.draft),scope:signature(r,t)}
      return say((t.root?'确认将写回本机文件 '+t.files.filter((f,i)=>f.text!==t.draft![i]).map(f=>t.root+'/'+f.path).join('、')+'，不会自动提交 Git。\n':'')+label(t)+' 将更新为 v'+(t.rev+1)+' 并送审。'+
        (old.length?'\n验收失效　'+old.join('、'):'')+(down.length?'\n等待复核　'+down.join('、'):'')+'\n下方是本次改动。请回复“确认”或“取消”。')
    }
    const back=cmd.match(commands.reject)
    if(back){reject(r,t,back[1]);return say('已退回开发，原审查和测试结果已失效。')}
    if(commands.rejection.test(cmd))return say('请用“退回 原因”说明需要修复的问题。')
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
  }catch(e){delete c.pending;say(e instanceof Error?e.message:String(e))}
}
