import {launchBrowser} from './diagnostics/evidence.mjs'
import {strict as assert} from 'node:assert'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {mkdir} from 'node:fs/promises'

await mkdir('.cache',{recursive:true})
const browser=await launchBrowser()
const page=await browser.newPage({viewport:{width:1280,height:800}})
const errors=[]
page.on('pageerror',e=>errors.push(String(e)))
page.setDefaultTimeout(4000)
const button=name=>page.getByRole('button',{name,exact:true})
const click=name=>button(name).click()
const storage=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('row.local')).data).then(JSON.parse)
const say=async text=>{const el=page.getByLabel('输入消息');await el.fill(text);await el.press('Enter')}
const taskContext=page.locator('.chatHead')
const tree=page.getByRole('complementary',{name:'项目文件',exact:true})
const fileRow=name=>tree.getByRole('button',{name,exact:true})
const menu=page.getByRole('menu')
async function choose(row,action){
  await row.click({button:'right'})
  await menu.getByRole('menuitem',{name:action,exact:true}).click()
  await menu.waitFor({state:'hidden'})
}
async function createTask(name){
  await click('新建任务')
  await page.getByLabel('任务名称').fill(name)
  await click('创建任务')
  await taskContext.getByText(name,{exact:false}).waitFor()
}
try{
  // IPC contract test with substituted Tauri commands. This test never operates on a real Git project.
  await page.addInitScript(()=>{
    window.calls=[]
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.copied=text}}})
    window.disk=sessionStorage.disk??'export const value = 1\n'
    const project={name:'app',root:'C:/app',branch:'main',head:'12345678',paths:['src/value.ts','README.md'],truncated:false}
    window.__TAURI__={core:{invoke:async(method,args)=>{
      window.calls.push({method,args})
      if(method==='load')return JSON.parse(localStorage.getItem('row.'+args.name))
      if(method==='save'){
        const key='row.'+args.name
        const revision=JSON.parse(localStorage.getItem(key))?.revision||0
        if(revision!==args.expected)throw Error('旧写入')
        localStorage.setItem(key,JSON.stringify({data:args.data,revision:revision+1}))
        return revision+1
      }
      if(method==='choose_project')return project
      if(method==='list_project'){
        if(args.root!==project.root)throw Error('目录不可用')
        return project
      }
      if(method==='finish_project')return
      if(method==='prepare_git_flow')return [{
        projectId:'p1',projectRoot:project.root,workspaceRoot:project.root,
        mode:args.mode,defaultBranch:'main',branch:'main'
      }]
      if(method==='verify_git_flow')return
      if(method==='read_plan_file')return JSON.parse(sessionStorage.getItem(args.root+'/'+args.path))
      if(method==='write_plan_file'){
        const source={path:args.path,text:args.text,base:'',branch:args.branch??'main',head:project.head}
        sessionStorage.setItem(args.root+'/'+args.path,JSON.stringify(source))
        return source
      }
      if(method==='snapshot_task_changes')return [{root:project.root,path:'src/value.ts',branch:project.branch,head:project.head,
        status:'modified',before:'export const value = 0\n',after:window.disk}]
      if(method==='read_project')return {path:args.path,branch:project.branch,head:project.head,base:'export const value = 0\n',text:args.path==='README.md'?'说明':window.disk}
      if(method==='verify_project_files'||method==='write_project_files'){
        if(args.files.some(f=>f.expected!==(f.path==='README.md'?'说明':window.disk)))throw Error('磁盘文件已变化')
        if(method==='write_project_files')window.batch=args.files
        return
      }
      if(method==='ask'&&args.prompt.includes('产品方案和技术方案'))return JSON.stringify({title:'改进工程',goal:'修改常量',criteria:['值为 2'],implementation:'更新常量',verification:['核对常量值']})
      if(method==='ask')return 'export const value = 2'
      if(args.expected!==window.disk||args.head!==project.head)throw Error('磁盘文件已变化')
      if(method==='write_project'){sessionStorage.disk=window.disk=args.text;return}
      if(method==='verify_project')return
      if(method==='run_tests')return {passed:true,output:'ok 1 - unit test'}
      throw Error(method)
    }}}
  })
  await page.goto(pathToFileURL(resolve(process.env.PLY2_DIST??'dist','index.html')).href)
  await click('添加本地项目')
  await click('添加项目')
  await click('创建第一个需求')
  await page.locator('.projectOptions').getByText('app').click()
  await page.getByLabel('需求内容或链接').fill('改进工程')
  await click('创建需求')
  await createTask('更新常量')
  const project=fileRow('app')
  const folder=fileRow('src')
  const file=fileRow('value.ts')
  await choose(project,'复制项目路径')
  assert.equal(await page.evaluate(()=>window.copied),'C:/app')
  const listCalls=await page.evaluate(()=>window.calls.filter(call=>call.method==='list_project').length)
  await choose(project,'刷新文件与 Git 状态')
  await page.waitForFunction(count=>window.calls.filter(call=>call.method==='list_project').length>count,listCalls)
  await choose(project,'收起项目')
  await folder.waitFor({state:'hidden'})
  await choose(project,'展开项目')
  await choose(folder,'复制相对路径')
  assert.equal(await page.evaluate(()=>window.copied),'src')
  await choose(folder,'展开文件夹')
  await choose(file,'复制相对路径')
  assert.equal(await page.evaluate(()=>window.copied),'src/value.ts')
  await choose(file,'复制绝对路径')
  assert.equal(await page.evaluate(()=>window.copied),'C:/app/src/value.ts')
  assert.equal(await file.getAttribute('aria-current'),null)
  await choose(file,'打开文件')
  assert.equal(await file.getAttribute('aria-current'),'page')
  const editor=page.locator('.cm-content[contenteditable=true]')
  await editor.waitFor()
  await editor.press('ControlOrMeta+End')
  await page.keyboard.insertText('// first')
  await choose(file,'关闭标签页')
  await page.getByRole('dialog',{name:'未保存的修改'}).getByRole('button',{name:'继续编辑'}).click()
  assert.match(await editor.innerText(),/first/)
  await say('解释改动')
  await page.locator('.chat').getByText('export const value = 2').waitFor()
  await createTask('复核修改')
  assert.equal(await folder.getAttribute('aria-expanded'),'true')
  assert.equal(await file.getAttribute('aria-current'),'page')
  assert.match(await editor.innerText(),/first/)
  await editor.press('ControlOrMeta+End')
  await page.keyboard.insertText('// second')
  await click('保存')
  await page.waitForFunction(()=>window.disk.includes('second'))
  await page.waitForFunction(()=>JSON.parse(JSON.parse(localStorage.getItem('row.local')).data).requests[0].tasks[3].changes?.[0].after.includes('second'))
  await page.locator('.sidebar-task[data-task="3"]').click()
  assert.match(await editor.innerText(),/first.*second/s)
  await editor.press('ControlOrMeta+End')
  await page.keyboard.insertText('// third')
  await page.evaluate(()=>{window.disk+='// external'})
  await click('保存')
  await page.getByText(/磁盘文件已变化/).waitFor()
  assert.match(await page.evaluate(()=>window.disk),/second/)
  await page.reload()
  assert.match(await editor.innerText(),/first.*second.*third/s)
  assert.equal((await storage()).requests[0].selected,3)
  await page.evaluate(()=>{
    const row=JSON.parse(localStorage.getItem('row.local'))
    const data=JSON.parse(row.data),task=data.requests[0].tasks[2]
    task.phase='已验收'
    task.review=task.test=task.accepted=task.rev
    task.evidence='手动验证常量取值'
    row.data=JSON.stringify(data)
    localStorage.setItem('row.local',JSON.stringify(row))
  })
  await page.reload()
  await click('保存')
  const impact=page.getByRole('dialog',{name:'修订影响'})
  await impact.getByText(/1 项验收将失效/).waitFor()
  await impact.getByRole('button',{name:'取消'}).click()
  assert.equal((await storage()).requests[0].tasks[2].phase,'已验收')
  assert.doesNotMatch(await page.evaluate(()=>window.disk),/third/)
  assert.match(await editor.innerText(),/third/)
  await click('保存')
  await impact.getByRole('button',{name:'确认修订'}).click()
  await page.waitForFunction(()=>window.disk.includes('third'))
  await page.waitForFunction(()=>JSON.parse(JSON.parse(localStorage.getItem('row.local')).data).requests[0].tasks[2].accepted===undefined)
  assert.deepEqual(errors,[])
  console.log('PASS 项目、目录与文件菜单，同需求任务共享编辑草稿，拒绝按旧版本写回')
}finally{await browser.close()}
