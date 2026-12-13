import {projectFilesKey, waitForPlans} from '../desktop-fixture.mjs'

export const button = (scope, name) => scope.getByRole('button', {name, exact:true})
export const projectTree = page => page.getByRole('complementary', {name:'项目文件', exact:true})
export const editor = page => page.locator('.cm-content')
export const tab = (page, name) => page.getByRole('tab', {name, exact:true})
export const composer = page => page.getByRole('textbox', {name:'输入消息', exact:true})
export const requestRow = (page, title) => page.locator('.sidebar-request').filter({has:button(page,title)})
export const taskRow = (request, name) => request.locator('.sidebar-task').filter({hasText:name})

export function projectFixture(name, files = {'src/value.ts':'export const value = 1\n'}){
  return {
    project:{name,root:'C:/test/ply2/'+name,branch:'main',head:'12345678',paths:Object.keys(files),truncated:false},
    files
  }
}

export async function chooseProject(page,{project,files}){
  await page.evaluate(({key,project,files})=>{
    const otherFiles=(JSON.parse(sessionStorage.getItem(key))??[]).filter(file=>file.root!==project.root)
    const projectFiles=Object.entries(files).map(([path,text])=>({
      root:project.root,branch:project.branch,head:project.head,path,text,base:text
    }))
    sessionStorage.setItem(key,JSON.stringify([...otherFiles,...projectFiles]))
    window.desktopProject=project
  },{key:projectFilesKey,project,files})
  await button(projectTree(page),'添加本地项目').click()
  await button(page.getByRole('dialog'),'添加项目').click()
  await button(projectTree(page),project.name).waitFor()
}

export function readDisk(page,root,path){
  return page.evaluate(({key,root,path})=>{
    const files=JSON.parse(sessionStorage.getItem(key))??[]
    return files.find(file=>file.root===root&&file.path===path)?.text
  },{key:projectFilesKey,root,path})
}

export function changeDisk(page,root,path,text){
  return page.evaluate(({key,root,path,text})=>{
    const files=JSON.parse(sessionStorage.getItem(key))??[]
    const file=files.find(file=>file.root===root&&file.path===path)
    if(!file)throw Error('找不到测试文件 '+root+'/'+path)
    file.text=text
    sessionStorage.setItem(key,JSON.stringify(files))
  },{key:projectFilesKey,root,path,text})
}

export async function appendCode(page,text){
  await editor(page).press('ControlOrMeta+End')
  await page.keyboard.insertText(text)
}

export async function createRequirement(page,title,project){
  await button(page,'新建需求').click()
  const dialog=page.getByRole('dialog',{name:'新建需求',exact:true})
  await dialog.getByRole('textbox',{name:'需求内容或链接',exact:true}).fill(title)
  if(project)await button(dialog.locator('.projectOptions'),project).click()
  await button(dialog,'创建需求').click()
  await waitForPlans(page)
  const request=requestRow(page,title)
  await request.waitFor()
  return request
}

export async function createTask(page,request,name,dependency){
  await button(request,'新建任务').click()
  const dialog=page.getByRole('dialog',{name:'新建任务',exact:true})
  await dialog.getByRole('textbox',{name:'任务名称',exact:true}).fill(name)
  if(dependency)await dialog.getByRole('checkbox',{name:dependency}).check()
  await button(dialog,'创建任务').click()
  await taskRow(request,name).waitFor()
}

export async function sendPrompt(page,text){
  const input=composer(page)
  await input.fill(text)
  await input.press('Enter')
}

export function desktopCalls(page,method){
  return page.evaluate(method=>window.desktopCalls.filter(call=>call.method===method).map(call=>call.args),method)
}

export function installLiveAgent(page){
  return page.evaluate(()=>{
    const bridge=window.__TAURI__.core
    const invoke=bridge.invoke
    bridge.Channel=class {}
    bridge.invoke=async(method,args)=>{
      if(method==='ask'&&args.events){
        window.desktopCalls.push({method,args})
        args.events.onmessage({type:'ready'})
        return new Promise((resolve,reject)=>{window.scenarioAgent={...args,resolve,reject}})
      }
      return invoke(method,args)
    }
  })
}

export async function emitAgentEvent(page,event){
  await page.waitForFunction(()=>!!window.scenarioAgent)
  await page.evaluate(event=>window.scenarioAgent.events.onmessage(event),event)
}
