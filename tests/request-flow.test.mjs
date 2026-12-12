import test from 'node:test'
import assert from 'node:assert/strict'
import {seed,upgrade} from '../src/data/seed.ts'
import {createRequirement} from '../src/domain/requirements.ts'
import {createFlow} from '../src/domain/flowDefinition.ts'
import {nodeCapability,parseFlowReply,selectNode} from '../src/domain/requestFlow.ts'
import {sessionEditor} from '../src/domain/sessionEditor.ts'
import {openTask,request} from '../src/domain/workflow.ts'
import {projectsBusy} from '../src/domain/directories.ts'

const advance={name:'advance_node',arguments:{summary:'方案已就绪'}}
const write={name:'write_plan',arguments:{document:'product',markdown:'# 商品查询'}}
const read={name:'read_task',arguments:{id:1}}

test('不同需求可使用不同节点、顺序和工具，切换到另一需求不改变工具作用域',()=>{
  const w=seed()
  const definition={id:'bugfix',nodes:[
    {id:'triage',title:'定位问题',instruction:'检查复现条件',tools:['trace']},
    {id:'verify',title:'验证修复',instruction:'确认故障已排除'}
  ]}
  const bug=createRequirement(w,'导出文件为空',[],undefined,definition)
  const trace={name:'trace',description:'查询复现记录',parameters:{type:'object'},query:true,
    run:(r,args,node)=>r.title+' · '+node.title}
  definition.nodes.reverse()
  const capability=nodeCapability(bug,'triage',[trace])
  const product=createRequirement(w,'商品查询',[])
  const context=JSON.parse(capability.prompt('分析问题').split('\n').at(-1))
  assert.deepEqual(context.workflow.definition.nodes.map(n=>n.id),['triage','verify'])
  assert.deepEqual(context.tools.map(t=>t.name),['get_workflow','read_task','trace','advance_node'])
  const [result]=capability.execute([{name:'trace',arguments:{}},advance])
  assert.equal(result.result,'导出文件为空 · 定位问题')
  assert.equal(bug.flow.current,'verify')
  assert.equal(product.flow.current,'product')
  assert.equal(product.tasks[0].phase,'设计')
  assert.throws(()=>capability.execute([advance]),/已更新/)
  const verify=nodeCapability(bug,'verify',[trace])
  assert.throws(()=>verify.execute([{name:'trace',arguments:{}}]),/没有工具/)
  verify.execute([advance])
  assert.equal(bug.flow.current,null)
  assert.deepEqual(Object.keys(bug.flow.results),['triage','verify'])
  assert.throws(()=>createFlow({id:'bad',nodes:[definition.nodes[0],definition.nodes[0]]}),/唯一/)
})

test('已暂停、跳步、重复、过期和格式错误的调用不会推进节点或覆盖方案',()=>{
  const r=request('商品查询','web')
  const original=structuredClone(r)
  const current=nodeCapability(r,'product')
  assert.throws(()=>nodeCapability(r,'technical').execute([advance]),/当前流程节点/)
  assert.throws(()=>current.execute([advance,advance]),/最后/)
  assert.throws(()=>current.execute([write,{...advance,arguments:{}}]),/摘要/)
  assert.throws(()=>current.execute([{...write,arguments:{...write.arguments,document:'technical'}},advance]),/不一致/)
  assert.throws(()=>current.execute([write,{name:'missing',arguments:{}}]),/没有工具/)
  assert.deepEqual(r,original)
  r.paused=true
  assert.throws(()=>current.execute([advance]),/暂停/)
  r.paused=false
  r.tasks[0].files[0].text='人工刚刚保存'
  assert.throws(()=>current.execute([write,advance]),/已更新/)
  assert.equal(r.tasks[0].files[0].text,'人工刚刚保存')
  assert.equal(r.flow.current,'product')
  const result=nodeCapability(r,'product').execute([read])
  assert.equal(JSON.parse(result[0].result).files[0].text,'人工刚刚保存')
})

test('未到达节点不能切换会话，升级保留旧草稿，推进后可以切换',()=>{
  const w=seed(),r=createRequirement(w,'订单',[])
  const channel=selectNode(w,r,'product')
  const initial=structuredClone(w)
  assert.throws(()=>selectNode(w,r,'technical'),/尚未到达/)
  assert.deepEqual(w,initial)
  r.flow.sessions.technical={...channel,draft:'技术草稿'}
  r.activeNode='technical'
  upgrade(w)
  assert.equal(r.activeNode,undefined)
  nodeCapability(r,'product').execute([advance])
  assert.equal(selectNode(w,r,'technical').draft,'技术草稿')
  assert.equal(selectNode(w,r,'product'),channel)
})

test('旧需求保留任务及草稿，节点和任务共享编辑器，项目占用包含节点执行',()=>{
  const w=seed(),r=createRequirement(w,'商品查询',[])
  delete r.flow
  r.tasks[0].talk.draft='原任务草稿'
  upgrade(w)
  assert.equal(r.flow.current,'product')
  const channel=selectNode(w,r,'product')
  const tab=sessionEditor(w).documentPath
  assert.equal(tab.path,'product.md')
  tab.draft='场景'
  assert.throws(()=>nodeCapability(r,'product').execute([write,advance]),/草稿/)
  assert.equal(r.flow.current,'product')
  nodeCapability(r,'product').execute([advance])
  selectNode(w,r,'technical')
  assert.equal(sessionEditor(w).documentPath.path,'technical.md')
  openTask(w,0,r.tasks[0])
  assert.equal(r.activeNode,undefined)
  assert.equal(sessionEditor(w).documentPath.path,'technical.md')
  assert.equal(r.tasks[0].talk.draft,'原任务草稿')
  assert.equal(selectNode(w,r,'product'),channel)
  assert.equal(sessionEditor(w).documentPath.draft,'场景')
  r.projects=['web']
  r.primaryRoot='C:/web'
  assert.equal(projectsBusy(w,[{channel}],['C:/web']),true)
  assert.equal(projectsBusy(w,[{channel}],['C:/other']),false)
})

test('普通回复不驱动工作流，结构化调用兼容 Markdown JSON 围栏',()=>{
  assert.deepEqual(parseFlowReply('方案已完成，进入下一步').calls,[])
  const reply={message:'已就绪',calls:[advance]}
  const fence=String.fromCharCode(96).repeat(3)
  assert.deepEqual(parseFlowReply(fence+'json\n'+JSON.stringify(reply)+'\n'+fence),reply)
  assert.throws(()=>parseFlowReply('{"calls":[{"name":"advance_node"}]}'),/格式/)
})

test('旧版拆解节点获得任务树工具，批量编排可随流程推进一次提交',()=>{
  const w=seed(),r=createRequirement(w,'商品查询',[])
  const plan=r.flow.definition.nodes.find(node=>node.id==='plan')
  plan.tools=['create_tasks']
  r.flow.current='plan'
  r.flow.results.product='产品方案已就绪'
  r.flow.results.technical='技术方案已就绪'
  r.flow.sessions.plan={agent:'Codex',draft:'继续细化任务',messages:[]}
  const session=r.flow.sessions.plan
  upgrade(w)
  assert.equal(r.flow.sessions.plan,session)
  assert.equal(r.flow.current,'plan')
  assert.equal(r.flow.results.technical,'技术方案已就绪')
  const capability=nodeCapability(r,'plan')
  const context=JSON.parse(capability.prompt('拆解任务').split('\n').at(-1))
  assert.deepEqual(context.tools.map(tool=>tool.name),['get_workflow','read_task','create_tasks','arrange_tasks','advance_node'])
  assert.deepEqual(context.workflow.plan,{tasks:[],nextTaskId:3})

  const create={name:'create_tasks',arguments:{tasks:[
    {name:'商品查询',project:'',deps:[2]},
    {name:'查询页面',project:'',deps:[]}
  ]}}
  const arrange={name:'arrange_tasks',arguments:{moves:[{taskId:4,targetId:3,position:'inside'}]}}
  const invalid={name:'arrange_tasks',arguments:{moves:[{taskId:4,targetId:2,position:'inside'}]}}
  const before=structuredClone(r)
  assert.throws(()=>capability.execute([create,invalid,advance]),/开发任务/)
  assert.deepEqual(r,before)
  capability.execute([create,arrange,advance])
  assert.equal(r.flow.current,'review')
  const [result]=nodeCapability(r,'review').execute([{name:'get_workflow',arguments:{}}])
  const workflow=JSON.parse(result.result)
  assert.deepEqual(workflow.plan,{tasks:[{id:3,children:[{id:4,children:[]}]}],nextTaskId:5})
  assert.equal(workflow.tasks[3].parentId,3)
  assert.deepEqual(workflow.tasks[3].deps,[])
})
