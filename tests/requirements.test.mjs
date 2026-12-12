import test from 'node:test'
import assert from 'node:assert/strict'
import {seed,upgrade} from '../src/data/seed.ts'
import {request,take,requestProjects,incomplete,thread} from '../src/domain/workflow.ts'
import {availableProjects,createRequirement,fillPlans,parsePlan,planPrompt} from '../src/domain/requirements.ts'
import {bindChatProject,chatDirectories} from '../src/domain/directories.ts'

test('同名需求可独立创建，选择顺序、方案归属和执行配置随需求保存',()=>{
  const w=seed()
  const projects=[{name:'服务',root:'/api'},{name:'应用',root:'/ui'}]
  w.projects=projects
  w.settings.planner='Claude'
  w.settings.plannerModel='sonnet'
  const r=createRequirement(w,'支持按地区导出订单',[...projects].reverse())
  w.settings.planner='Codex'
  w.settings.plannerModel=''
  const another=createRequirement(w,r.brief,projects)
  assert.notEqual(r.title,another.title)
  assert.deepEqual(r.projectRoots,['/ui','/api'])
  assert.equal(r.primaryRoot,'/ui')
  assert.deepEqual(requestProjects(r),['应用','服务'])
  assert.ok(r.tasks.every(t=>t.project==='应用'&&t.talk.agent==='Claude'&&t.talk.model==='sonnet'))
  assert.equal(another.talk.agent,'Codex')
  assert.deepEqual(r.tasks[1].deps,[1])
  fillPlans(w,r,{title:r.title,goal:r.brief,criteria:['仅导出选定地区的订单'],
    implementation:'向查询传入已选地区',verification:['核对导出记录的地区字段']})
  assert.ok(r.tasks.every(t=>!incomplete(t)))
  assert.ok(another.tasks.every(t=>incomplete(t)))
  assert.deepEqual(upgrade(JSON.parse(JSON.stringify(w))).requests[0].projects,r.projects)
  w.requests.push(request('历史需求','历史项目'))
  w.projects.push({name:'普通目录',root:'/folder',folder:true})
  assert.deepEqual(availableProjects(w).map(p=>p.name),['服务','应用'])
  for(const item of [{name:'历史项目'},w.projects.at(-1),{name:'外部目录',root:'/missing'}])
    assert.throws(()=>createRequirement(w,'需求',[item]),/Git/)
})

test('空白需求及不完整链接不能创建',()=>{
  const w=seed()
  for(const input of ['  ','https://','https://user:password@example.com']){
    assert.throws(()=>createRequirement(w,input,[{name:'app'}]))
  }
  assert.equal(w.requests.length,0)
})

test('历史会话项目迁移后保留关联顺序，重新绑定不会重复追加',()=>{
  const w=seed()
  const chat={...thread(),title:'订单评审',project:{name:'应用'}}
  w.chats.push(chat)
  upgrade(w)
  assert.equal(Object.hasOwn(chat,'project'),false)
  assert.deepEqual(chat.projects,[{name:'应用'}])
  assert.equal(chatDirectories(chat),undefined)

  bindChatProject(chat,{name:'服务',root:'/api'})
  assert.throws(()=>bindChatProject(chat,{name:'演示'}),/Git/)
  bindChatProject(chat,{name:'应用',root:'/ui'})
  bindChatProject(chat,{name:'接口服务',root:'/api'})
  assert.throws(()=>bindChatProject(chat,{name:'接口服务'}),/Git/)
  assert.deepEqual(chat.projects,[{name:'应用',root:'/ui'},{name:'接口服务',root:'/api'}])
  assert.deepEqual(chatDirectories(chat),{cwd:'/ui',related:['/api']})
  assert.deepEqual(upgrade(structuredClone(w)),w)
})

test('只将正文和项目名交给 Agent，拒绝无效结果和人工接管后的迟到回复',()=>{
  const w=seed()
  w.projects=[{name:'app',root:'/work/app'}]
  const r=createRequirement(w,'https://example.org/issue/92?token=secret',w.projects)
  const prompt=planPrompt(r,'改进导出')
  assert.match(prompt,/改进导出/)
  assert.doesNotMatch(prompt,/secret|\/work\//)
  assert.throws(()=>parsePlan('无效'))
  assert.throws(()=>parsePlan('{"title":"无正文"}'))
  assert.throws(()=>parsePlan('{"error":"登录"}'))
  const plan=parsePlan(JSON.stringify({title:'导出',goal:'导出账单',criteria:['仅导出本月'],implementation:'筛选本月账单',verification:['核对起止日期']}))
  r.paused=true
  assert.throws(()=>fillPlans(w,r,plan),/暂停/)
  r.paused=false
  take(r,r.tasks[0])
  const original=structuredClone(r)
  assert.throws(()=>fillPlans(w,r,plan),/接管/)
  assert.deepEqual(r,original)
})

test('旧版方案导入主工作区，保留修改、验收记录及旧草稿，重启不重复导入',async()=>{
  const {importLegacyPlans}=await import('../src/data/legacyPlans.ts')
  const w=seed()
  w.projects=[{name:'web',root:'C:/we b'}]
  const r=createRequirement(w,'旧版方案',w.projects)
  const dir='.ply2/requirements/12345678-1234-1234-1234-123456789abc/'
  for(const t of r.tasks){
    t.root=r.primaryRoot
    const f=t.files[0]
    f.path=dir+f.path
    f.head='abc'
    t.talk.editor={active:0,tabs:[{root:t.root,name:'web',path:f.path}]}
  }
  const [product,technical]=r.tasks
  technical.phase='已验收'
  technical.review=technical.test=technical.accepted=technical.rev
  technical.talk.editor.tabs[0].draft='人工草稿'
  const snapshot=technical.files[0].text
  assert.ok(await importLegacyPlans(w,async(root,path)=>({path,text:'外部修改 '+path,base:''})))
  assert.equal(product.files[0].text,'外部修改 '+dir+'product.md')
  assert.equal(technical.files[0].text,snapshot)
  assert.equal(technical.accepted,technical.rev)
  assert.equal(r.documents[0].source.text,'外部修改 '+dir+'technical.md')
  assert.deepEqual(technical.talk.editor.tabs[0],{name:'需求文档',path:'technical.md',draft:'人工草稿'})
  assert.equal(await importLegacyPlans(w,()=>assert.fail('重复导入')),false)
})
