import {LocalizedError} from '../i18n/messages.ts'
import {requestThreads} from './directories.ts'
import type {FlowTool} from './requestFlow.ts'
import {planDocumentMatch,updatePlanDocument} from './planChanges.ts'
import {incompletePlan,planDocument,planFiles,requestPlanFile,requestPlanPath} from './planFiles.ts'
import {movePlanTask,revealPlanTask} from './planTree.ts'
import {affected,done,get,label,newTask,nextTaskId,requestProjects,type Request} from './workflow.ts'

function writePlan(r:Request,{document,markdown}:Record<string,unknown>){
  if(document!=='product'&&document!=='technical')throw new LocalizedError('chat.flow.planDocument')
  if(typeof markdown!=='string'||!markdown.trim())throw new LocalizedError('chat.flow.planContent')
  if(incompletePlan(markdown))throw new LocalizedError('chat.flow.incompletePlan')
  const file=requestPlanFile(r,document)
  if(!file)throw new LocalizedError('chat.flow.missingPlan',{path:planFiles[document]})
  const {task,source}=file
  const project=requestPlanPath(r,source.path)
  const path=project?.path??source.path
  if(source.text!==markdown){
    const scope=affected(r,task)
    const lock=scope.find(t=>t.draft||t.talk.pending)
    if(lock)throw new LocalizedError('chat.flow.planLocked',{task:label(lock)})
    if(scope.some(done))throw new LocalizedError('chat.flow.acceptedPlan')
    updatePlanDocument(r,task,source,markdown)
  }
  const matches=planDocumentMatch(r,task,source)
  for(const tab of [...r.editor?.tabs??[],...requestThreads(r).flatMap(t=>t.editor?.tabs??[])]){
    if(matches(tab)){
      delete tab.draft
      delete tab.original
    }
  }
  return path+' · v'+task.rev
}

type TaskSpec={name:string,project:string,deps:number[],parentId?:number|null,description?:string,acceptanceCriteria?:string[],goTests?:string[][]}
const taskId=(value:unknown):value is number=>typeof value==='number'&&Number.isSafeInteger(value)&&value>0

function createTasks(r:Request,{tasks}:Record<string,unknown>){
  if(!Array.isArray(tasks)||!tasks.length)throw new LocalizedError('chat.flow.tasksRequired')
  const projects=requestProjects(r)
  const names=projects.length?projects:['']
  const specs=tasks.map((raw:unknown):TaskSpec=>{
    if(!raw||typeof raw!=='object')throw new LocalizedError('chat.flow.taskFields')
    const {name,project,deps,parentId,description,acceptanceCriteria,goTests}=raw as Record<string,unknown>
    if(typeof name!=='string'||!name.trim())throw new LocalizedError('chat.flow.taskName')
    if(typeof project!=='string'||!names.includes(project))throw new LocalizedError('chat.flow.taskProject')
    if(!Array.isArray(deps)||!deps.every(taskId))throw new LocalizedError('chat.flow.dependencyIds')
    // Automatically delivered plans travel with the task, not as runnable dependencies.
    const dependencies=r.autoDeliver?deps.filter(id=>!r.tasks.some(t=>t.id===id&&t.kind==='设计')):deps
    if(parentId!==undefined&&parentId!==null&&!taskId(parentId))throw new LocalizedError('chat.flow.parentId')
    if(description!==undefined&&(typeof description!=='string'||!description.trim()))throw new LocalizedError('chat.flow.taskDescription')
    if(acceptanceCriteria!==undefined&&(!Array.isArray(acceptanceCriteria)||!acceptanceCriteria.length||
      !acceptanceCriteria.every(line=>typeof line==='string'&&line.trim())))throw new LocalizedError('chat.flow.taskCriteria')
    if(goTests!==undefined&&(!Array.isArray(goTests)||!goTests.length||!project||
      goTests.some(group=>!Array.isArray(group)||!group.length||group.some(path=>typeof path!=='string'||!path.trim()))))
      throw new LocalizedError('chat.flow.taskCriteria')
    return {name:name.trim(),project,goTests,deps:[...new Set<number>(dependencies)],parentId,
      description:description?.trim(),acceptanceCriteria:acceptanceCriteria?.map(line=>line.trim())}
  })

  let nextId=nextTaskId(r)
  const seen=new Set<string>()
  const entries=specs.map(spec=>{
    const key=JSON.stringify([spec.project,spec.name])
    if(seen.has(key))throw new LocalizedError('chat.flow.duplicateTasks')
    seen.add(key)
    const matches=r.tasks.filter(t=>t.name===spec.name&&t.project===spec.project)
    if(matches.length){
      const task=matches[0]
      if(matches.length!==1||task.kind!=='开发'||
        task.deps.length!==spec.deps.length||task.deps.some(id=>!spec.deps.includes(id))||
        spec.parentId!==undefined&&task.parentId!==(spec.parentId??undefined)||
        spec.goTests!==undefined&&JSON.stringify(task.goTests)!==JSON.stringify(spec.goTests)||
        spec.description!==undefined&&task.description!==spec.description||
        spec.acceptanceCriteria!==undefined&&(task.acceptanceCriteria?.length!==spec.acceptanceCriteria.length||
          spec.acceptanceCriteria.some((line,index)=>line!==task.acceptanceCriteria?.[index])))
        throw new LocalizedError('chat.flow.differentTask',{task:label(task)})
      return {spec,id:task.id,existing:true}
    }
    return {spec,id:nextId++,existing:false}
  })
  const ids=new Set([...r.tasks.map(t=>t.id),...entries.map(entry=>entry.id)])
  for(const {spec} of entries){
    const missing=spec.deps.find(id=>!ids.has(id))
    if(missing!==undefined)throw new LocalizedError('chat.flow.missingDependency',{id:String(missing)})
  }

  const additions=entries.filter(entry=>!entry.existing)
  const parents=new Map(r.tasks.filter(task=>task.kind==='开发').map(task=>[task.id,task.parentId]))
  for(const {id,spec} of additions)parents.set(id,spec.parentId??undefined)
  for(const {id,spec} of additions){
    const path=new Set([id])
    let parent=spec.parentId??undefined
    while(parent!==undefined){
      if(!parents.has(parent))throw new LocalizedError('chat.flow.missingParent',{id:String(parent)})
      if(path.has(parent))throw new LocalizedError('chat.flow.parentCycle')
      path.add(parent)
      parent=parents.get(parent)
    }
  }

  const ready=new Set(r.tasks.map(t=>t.id))
  let remaining=additions
  while(remaining.length){
    const waiting=remaining.filter(entry=>{
      if(!entry.spec.deps.every(id=>ready.has(id)))return true
      ready.add(entry.id)
      return false
    })
    if(waiting.length===remaining.length)throw new LocalizedError('chat.flow.dependencyCycle')
    remaining=waiting
  }

  // IDs are assigned in the order given, including when a dependency follows its dependent.
  const created=additions.map(({spec})=>{
    const task=newTask(r,spec.name,spec.project,[],[])
    if(spec.project&&r.projects?.length)task.scopedProject=true
    task.deps=spec.deps
    if(spec.parentId!=null)task.parentId=spec.parentId
    if(spec.goTests)task.goTests=spec.goTests
    if(spec.description!==undefined)task.description=spec.description
    if(spec.acceptanceCriteria!==undefined)task.acceptanceCriteria=spec.acceptanceCriteria
    return task
  })
  for(const task of created)revealPlanTask(r,task)
  return entries.map(({id,spec})=>'T'+id+' '+spec.name).join('\n')
}

const planPositions=['before','after','inside'] as const

const arrangeTasks:FlowTool['run']=(r,{moves},_node,translate)=>{
  if(!Array.isArray(moves)||!moves.length)throw new LocalizedError('chat.flow.movesRequired')
  const plan={...r,tasks:r.tasks.map(task=>({...task})),planOrder:r.planOrder?.slice()}
  const updated=moves.map((raw:unknown)=>{
    if(!raw||typeof raw!=='object')throw new LocalizedError('chat.flow.moveFields')
    const {taskId:id,targetId,position}=raw as Record<string,unknown>
    if(!taskId(id)||!taskId(targetId))throw new LocalizedError('chat.flow.moveIds')
    if(position!=='before'&&position!=='after'&&position!=='inside')throw new LocalizedError('chat.flow.movePosition')
    const task=get(plan,id),target=get(plan,targetId)
    movePlanTask(plan,task,target,position)
    return task
  })
  for(const {id,parentId} of updated){
    const task=get(r,id)
    if(parentId===undefined)delete task.parentId
    else task.parentId=parentId
  }
  if(plan.planOrder)r.planOrder=plan.planOrder
  if(plan.collapsedBranches)r.collapsedBranches=plan.collapsedBranches
  return [translate('chat.flow.tasksReordered'),...Array.from(new Set(updated),label)].join('\n')
}

export const deliverableTools:FlowTool[]=[
  {
    name:'write_plan',
    description:'将完整 Markdown 写入当前节点对应的方案文档。方案补齐后可在同一批调用中推进。',
    parameters:{type:'object',additionalProperties:false,required:['document','markdown'],properties:{
      document:{type:'string',enum:['product','technical'],description:'product 为产品方案，technical 为技术方案。'},
      markdown:{type:'string',minLength:1,description:'完整方案文档的 Markdown 内容。'}
    }},
    run:(r,args,node)=>{
      if(node?.document&&args.document!==planDocument(node.document))throw new LocalizedError('chat.flow.wrongPlan')
      return writePlan(r,args)
    }
  },{
    name:'create_tasks',
    description:'在当前需求中创建开发任务。新任务从 workflow.plan.nextTaskId 开始按传入顺序分配编号。重复提交已有任务可返回原编号。',
    parameters:{type:'object',additionalProperties:false,required:['tasks'],properties:{
      tasks:{type:'array',minItems:1,items:{type:'object',additionalProperties:false,required:['name','project','deps'],properties:{
        name:{type:'string',minLength:1,description:'任务名称。'},
        description:{type:'string',minLength:1,description:'交给开发和审查 Agent 的任务说明。写清本任务负责的范围、具体产物及与其他任务的交接。'},
        goTests:{type:'array',minItems:1,items:{type:'array',minItems:1,items:{type:'string',minLength:1}},
          description:'仅在项目有明确 Go 专项验收范围时填写。每组是一次 go test 的相对包路径或同目录 Go 文件列表，如 [["./model/events"],["./api/event.go","./api/event_test.go"]]。不传命令或参数。省略时运行 ./...。'},
        acceptanceCriteria:{type:'array',minItems:1,items:{type:'string',minLength:1},
          description:'交给开发和审查 Agent 的本任务验收条件。每项说明验证输入或操作和预期结果。'},
        project:{type:'string',description:'需求关联项目的名称。未关联项目时填写空字符串。'},
        deps:{type:'array',items:{type:'integer',minimum:1},description:'执行前置任务的数字编号，例如 2 表示 T2。可以引用本批新任务。没有前置任务时填空数组。'},
        parentId:{type:['integer','null'],minimum:1,description:'开发计划中的上级开发任务编号，可以引用本批新任务。新建顶层任务时省略或填 null。重复提交已有任务时可省略。'}
      }}}
    }},
    run:createTasks
  },{
    name:'arrange_tasks',
    description:'依次移动当前需求中的开发任务及其子树，调整层级和同级顺序。执行依赖 deps 独立保留。',
    parameters:{type:'object',additionalProperties:false,required:['moves'],properties:{
      moves:{type:'array',minItems:1,items:{type:'object',additionalProperties:false,required:['taskId','targetId','position'],properties:{
        taskId:{type:'integer',minimum:1,description:'要移动的开发任务编号。'},
        targetId:{type:'integer',minimum:1,description:'目标开发任务编号。'},
        position:{type:'string',enum:planPositions,description:'before 或 after 移到目标任务同级的前面或后面，inside 作为目标任务的最后一个子任务。要移到顶层可放在顶层任务之前或之后。'}
      }}}
    }},
    run:arrangeTasks
  }
]
