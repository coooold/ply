import assert from 'node:assert/strict'
import {execFileSync,spawnSync} from 'node:child_process'
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {launchBrowser} from './diagnostics/evidence.mjs'
import {openDesktop,savedWorkspace,workspaceKey} from './desktop-fixture.mjs'
import {button,chooseProject,desktopCalls,projectFixture} from './fixtures/scenario-desktop.mjs'

const title='交付计费和展示'
const tasks={sum:'计算金额合计',parse:'读取小数金额',format:'展示账单合计'}
const sumTest='支持正数与负数的合计'
const parseTest='保留小数部分'
const formatTest='输出带两位小数的账单'
const reviewFinding='parse.mjs 第 1 行丢失小数部分'
const afterSum='export const sum = (a,b) => a+b\n'
const afterParse='export const parse = value => Number(value)\n'
const afterFormat='export const format = value => `¥${value.toFixed(2)}`\n'
const work=mkdtempSync(join(tmpdir(),'ply2-auto-delivery-'))
const git=(cwd,...args)=>execFileSync('git',args,{cwd,encoding:'utf8'})
const read=(root,path)=>readFileSync(join(root,path),'utf8')
const write=(root,path,text)=>{
  const file=join(root,path)
  mkdirSync(dirname(file),{recursive:true})
  writeFileSync(file,text)
}
const testSource=(fn,description,input,expected)=>[
  "import assert from 'node:assert/strict'",
  "import {test} from 'node:test'",
  "import {"+fn+"} from './"+fn+".mjs'",
  'test('+JSON.stringify(description)+',()=>assert.equal('+fn+'('+input+'),'+JSON.stringify(expected)+'))',
  ''
].join('\n')

function makeProject(name,files){
  const root=join(work,name).replaceAll('\\','/')
  files={...files,'.gitignore':'.ply2/\n', 'package.json':JSON.stringify({scripts:{test:'node --test --test-reporter=tap'}})}
  const fixture=projectFixture(name,files)
  mkdirSync(root)
  for(const [path,text] of Object.entries(files))write(root,path,text)
  git(root,'init','-q','-b','main')
  git(root,'config','core.autocrlf','false')
  git(root,'add','.')
  git(root,'-c','user.name=Ply2 fixture','-c','user.email=fixture@example.invalid',
    '-c','commit.gpgsign=false','-c','core.hooksPath='+join(work,'empty-hooks'),'commit','-qm','Fixture baseline')
  return {...fixture,project:{...fixture.project,root,head:git(root,'rev-parse','HEAD').trim()}}
}

function snapshot(root){
  const paths=new Set([
    ...git(root,'diff','HEAD','--name-only','-z').split('\0'),
    ...git(root,'ls-files','--others','--exclude-standard','-z').split('\0')
  ].filter(Boolean))
  const tracked=new Set(git(root,'ls-tree','-r','--name-only','-z','HEAD').split('\0'))
  const head=git(root,'rev-parse','HEAD').trim()
  const branch=git(root,'branch','--show-current').trim()
  return [...paths].map(path=>{
    const present=existsSync(join(root,path))
    const before=tracked.has(path)?git(root,'show','HEAD:'+path):''
    const after=present?read(root,path):''
    return {root,path,head,branch,before,after,status:!present?'deleted':tracked.has(path)?'modified':'added'}
  })
}

function runProjectTests(root){
  const npm=process.env.npm_execpath
  const [command,args]=npm?[process.execPath,[npm,'run','test']]:process.platform==='win32'
    ? [process.env.ComSpec??'cmd.exe',['/d','/s','/c','npm run test']]:['npm',['run','test']]
  const run=spawnSync(command,args,{cwd:root,encoding:'utf8',env:{...process.env,CI:'true'},timeout:10000})
  if(run.error)throw run.error
  return {passed:run.status===0,runner:'npm run test',output:run.stdout+run.stderr}
}

const calls=[]
const failed=[]
const development=new Map()
const firstDevelopers=new Set()
const bothDevelopers=Promise.withResolvers()
let browser
let page
try{
  const api=makeProject('billing-api',{
    'sum.mjs':'export const sum = () => 0\n',
    'sum.test.mjs':testSource('sum',sumTest,'-2,3',1)
  })
  const web=makeProject('billing-web',{
    'parse.mjs':'export const parse = () => 0\n',
    'parse.test.mjs':testSource('parse',parseTest,'"1.25"',1.25),
    'format.mjs':'export const format = () => ""\n'
  })
  const projects=[api.project,web.project]
  const roots=projects.map(project=>project.root)
  const summaryFor={plan:'已建立计算、读取和展示之间的依赖',review:'已复核验收版本和测试结果',archive:'已归档账单交付'}

  browser=await launchBrowser()
  page=await browser.newPage({viewport:{width:1280,height:800}})
  page.setDefaultTimeout(6000)
  page.on('pageerror',error=>failed.push(error.message))
  await page.exposeFunction('fixtureDelivery',async(method,args,accepted)=>{
    try{
      if(method==='prepare_git_flow'){
        assert.deepEqual(args.roots,roots)
        assert.equal(args.mode,'default')
        return projects.map(({root},index)=>({projectId:'p'+(index+1),projectRoot:root,workspaceRoot:root,
          mode:args.mode,defaultBranch:'main',branch:'main'}))
      }
      if(method==='verify_git_flow'){
        for(const workspace of args.workspaces){
          assert.ok(roots.includes(workspace.workspaceRoot))
          assert.equal(git(workspace.workspaceRoot,'branch','--show-current').trim(),workspace.branch)
        }
        return
      }
      if(method==='export_file'){
        write(work,'delivery.md',args.text)
        return true
      }
      if(method==='run_auto_tests'){
        assert.equal(args.roots.length,1)
        const [root]=args.roots
        assert.ok(roots.includes(root))
        const result=runProjectTests(root)
        calls.push({method,root,passed:result.passed})
        return result
      }
      if(method==='ask'){
        const root=args.directories?.cwd
        assert.ok(roots.includes(root))
        const lines=args.prompt.split('\n')
        if(args.pstack==='initial'){
          assert.match(args.prompt,new RegExp(title))
          calls.push({method,stage:'initial'})
          return {answer:JSON.stringify({
            title,goal:title,criteria:['合计支持负数，展示保留小数。'],
            implementation:'按项目实现合计和读取，最后补上展示。',
            verification:['运行每个项目的 npm 测试。']
          })}
        }
        if(lines[0]?.startsWith('你正在 Ply2 需求节点会话中工作。')){
          const {workflow,selectedNode:node}=JSON.parse(lines.at(-1))
          calls.push({method,stage:node})
          const summary=summaryFor[node]
          assert.ok(summary,'unexpected requirement node '+node)
          const steps=[]
          if(node==='plan'){
            const first=workflow.plan.nextTaskId
            steps.push({name:'create_tasks',arguments:{tasks:[
              {name:tasks.sum,project:api.project.name,deps:[]},
              {name:tasks.parse,project:web.project.name,deps:[]},
              {name:tasks.format,project:web.project.name,deps:[first,first+1]}
            ]}})
          }else{
            const delivered=workflow.tasks.filter(task=>task.kind==='开发')
            assert.equal(delivered.length,3)
            assert.ok(delivered.every(task=>task.review===task.rev&&task.test===task.rev&&task.accepted===task.rev))
          }
          steps.push({name:'advance_node',arguments:{summary}})
          return {answer:JSON.stringify({message:summary,calls:steps})}
        }
        const context=JSON.parse(lines.find(line=>line.startsWith('{"需求":')))
        const task=Object.values(tasks).find(name=>context.任务.endsWith(name))
        assert.ok(task,context.任务)
        const review=args.prompt.includes('请作为独立审查者')
        calls.push({method,task,review,session:args.sessionId})
        if(review){
          assert.equal(args.sessionId,'','审查须使用独立会话')
          const passed=task!==tasks.parse||development.get(task)>1
          return {session:'review-'+task,answer:JSON.stringify({passed,summary:passed?'当前改动符合任务约定':reviewFinding})}
        }
        const attempt=(development.get(task)??0)+1
        development.set(task,attempt)
        if(attempt===1&&task!==tasks.format){
          firstDevelopers.add(task)
          if(firstDevelopers.size===2)bothDevelopers.resolve()
          await bothDevelopers.promise
        }
        if(task===tasks.sum){
          assert.equal(root,api.project.root)
          if(attempt===2)assert.ok(args.prompt.includes(sumTest))
          write(root,'sum.mjs',attempt===1?'export const sum = (a,b) => a-b\n':afterSum)
        }else if(task===tasks.parse){
          assert.equal(root,web.project.root)
          if(attempt===2)assert.ok(args.prompt.includes(reviewFinding))
          write(root,'parse.mjs',attempt===1?'export const parse = value => parseInt(value)\n':afterParse)
        }else{
          assert.equal(root,web.project.root)
          assert.deepEqual(new Set(accepted),new Set([tasks.sum,tasks.parse]))
          assert.equal(context.前置成果.length,2)
          write(root,'format.mjs',afterFormat)
          write(root,'format.test.mjs',testSource('format',formatTest,'1.25','¥1.25'))
        }
        assert.equal(args.sessionId,attempt===1?'':'dev-'+task)
        return {session:'dev-'+task,answer:'已完成 '+task}
      }

      const {root,path}=args
      assert.ok(roots.includes(root))
      if(method==='snapshot_task_changes')return snapshot(root)
      const project=projects.find(project=>project.root===root)
      if(method==='list_project')return project
      assert.match(path,/^\.ply2\/requirements\/[\da-f-]+\/(product|technical)\.md$/i)
      const old=existsSync(join(root,path))?read(root,path):undefined
      const source={path,base:'',branch:project.branch,head:project.head}
      if(method==='read_plan_file')return old===undefined?null:{...source,text:old}
      assert.equal(args.expected?.text,old)
      write(root,path,args.text)
      return {...source,text:args.text}
    }catch(error){
      failed.push(method+': '+error.message)
      throw error
    }
  })

  await openDesktop(page)
  await page.evaluate(({key})=>{
    const core=window.__TAURI__.core,invoke=core.invoke
    const methods=new Set(['ask','prepare_git_flow','verify_git_flow','run_auto_tests','snapshot_task_changes',
      'read_plan_file','write_plan_file','list_project','export_file'])
    core.Channel=class{}
    core.invoke=async(method,args)=>{
      if(!methods.has(method))return invoke(method,args)
      const {events,...input}=args
      const completed=JSON.parse(sessionStorage.getItem(key))?.requests.at(-1)?.tasks
        .filter(task=>task.kind==='开发'&&task.phase==='已验收').map(task=>task.name)
      events?.onmessage({type:'ready'})
      const result=await window.fixtureDelivery(method,input,completed)
      if(method!=='ask')return result
      if(result.session)events?.onmessage({type:'session',id:result.session})
      return result.answer
    }
  },{key:workspaceKey})

  await chooseProject(page,api)
  await chooseProject(page,web)
  await button(page,'新建需求').click()
  const dialog=page.getByRole('dialog',{name:'新建需求'})
  await dialog.getByLabel('需求内容或链接').fill(title+'\n实现可用于账单的金额合计、读取和展示。')
  for(const project of projects){
    if(!await button(dialog,'移除 '+project.name).count())await button(dialog,project.name).click()
  }
  if(process.env.PLY2_EVIDENCE)await page.screenshot({path:join(process.env.PLY2_EVIDENCE,'new-request.png')})
  await button(dialog,'自动交付').click()
  await page.waitForFunction(({key,title})=>{
    const request=JSON.parse(sessionStorage.getItem(key))?.requests.find(request=>request.title===title)
    return request?.flow?.current===null
  },{key:workspaceKey,title},{timeout:25000})

  const request=(await savedWorkspace(page)).requests.find(request=>request.title===title)
  assert.equal(request.autoDeliver,true)
  assert.equal(request.flow.results.archive,summaryFor.archive)
  const delivered=request.tasks.filter(task=>task.kind==='开发')
  assert.deepEqual(delivered.map(task=>task.name),Object.values(tasks))
  assert.deepEqual(delivered[2].deps,delivered.slice(0,2).map(task=>task.id))
  for(const task of delivered){
    assert.equal(task.phase,'已验收')
    assert.deepEqual([task.review,task.test,task.accepted,task.run.rev],Array(4).fill(task.rev))
    assert.ok(task.run.passed)
  }
  assert.deepEqual(calls.filter(call=>call.stage).map(call=>call.stage),['initial','plan','review','archive'])
  assert.deepEqual(calls.filter(call=>call.method==='run_auto_tests'&&call.root===api.project.root).map(call=>call.passed),[false,true])
  assert.deepEqual(calls.filter(call=>call.method==='run_auto_tests'&&call.root===web.project.root).map(call=>call.passed),[true,true])
  assert.ok(delivered[0].qualityLog.some(entry=>entry.stage==='测试'&&entry.passed===false&&entry.summary.includes(sumTest)))
  assert.ok(delivered[1].qualityLog.some(entry=>entry.stage==='审查'&&entry.passed===false&&entry.summary.includes(reviewFinding)))
  assert.deepEqual(delivered.map(task=>task.changes.map(file=>file.path)),
    [['sum.mjs'],['parse.mjs'],['format.mjs','format.test.mjs']])
  assert.equal(read(api.project.root,'sum.mjs'),afterSum)
  assert.equal(read(web.project.root,'parse.mjs'),afterParse)
  assert.equal(read(web.project.root,'format.mjs'),afterFormat)
  for(const {root,head} of projects){
    assert.equal(git(root,'rev-parse','HEAD').trim(),head)
    assert.equal(git(root,'branch','--show-current').trim(),'main')
  }
  for(const name of ['product','technical']){
    assert.ok(read(roots[0],'.ply2/requirements/'+request.id+'/'+name+'.md').length)
  }
  const report=page.getByRole('dialog',{name:'需求设置与交付报告'})
  const withinReport=async element=>{
    const [item,body]=await Promise.all([element.boundingBox(),report.locator('.dialogBody').boundingBox()])
    assert.ok(item&&body&&item.y>=body.y&&item.y+item.height<=body.y+body.height,
      '报告摘要应在首屏可见：'+await element.innerText())
  }
  const readReport=async()=>{
    await button(page,'需求设置与交付报告').click()
    await withinReport(report.getByText('3 / 3 个执行任务已验收',{exact:true}))
    for(const task of delivered){
      const link=button(page,'T'+task.id+' '+task.name)
      const row=report.locator('.delivery-task').filter({has:link})
      await withinReport(row.getByRole('button',{name:'T'+task.id+' '+task.name,exact:true}))
      await withinReport(row.getByText('v'+task.rev+' · 已验收',{exact:true}))
    }
    await withinReport(report.getByText(summaryFor.archive,{exact:true}))
    assert.equal(await button(report,'保存流程与知识').count(),0)
    const details=report.getByText('完整记录',{exact:true})
    const record=report.locator('pre')
    assert.equal(await record.isVisible(),false)
    await details.click()
    const text=await record.innerText()
    assert.match(text,new RegExp(formatTest))
    assert.ok(text.includes(summaryFor.archive))
    await details.click()
    assert.equal(await record.isVisible(),false)
    return text
  }
  const reportText=await readReport()
  await button(report,'导出报告').click()
  await button(report,'关闭').first().click()
  assert.equal(read(work,'delivery.md'),reportText)
  await page.reload()
  assert.equal(await readReport(),reportText)
  const saved=(await savedWorkspace(page)).requests.find(request=>request.title===title)
  assert.equal(saved.flow.current,null)
  assert.deepEqual(saved.tasks.filter(task=>task.kind==='开发').map(task=>task.accepted),delivered.map(task=>task.rev))
  assert.deepEqual(await desktopCalls(page,'ask'),[],'已完成交付在重载后不应重新执行')
  assert.deepEqual(await desktopCalls(page,'run_auto_tests'),[])
  assert.deepEqual(failed,[])
  console.log('PASS 双项目自动交付、独立审查、真实 npm 测试与返修、依赖验收、交付报告和重载')
}catch(error){
  console.log(JSON.stringify({calls,failed},null,2))
  throw error
}finally{
  bothDevelopers.resolve()
  try{await browser?.close()}finally{rmSync(work,{recursive:true,force:true})}
}
