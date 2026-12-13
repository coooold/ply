import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'

export const workspaceKey='ply2.test.workspace'
export const projectFilesKey=workspaceKey+'.projectFiles'

// The production build is loaded unchanged. Only the native IPC boundary is replaced.
export async function openDesktop(page,{injectConflict=false}={}){
  await page.addInitScript(({key,projectFilesKey,injectConflict})=>{
    const revisionKey=key+'.revision'
    const projectFiles=()=>JSON.parse(sessionStorage.getItem(projectFilesKey))??[]
    window.desktopCalls=[]
    window.__TAURI__={core:{invoke:async(method,args)=>{
      window.desktopCalls.push({method,args})
      if(method==='storage_info')return ['C:/test/ply2','C:/test/ply2',null]
      if(method==='load_extensions'){
        if(window.failExtensionLoad)throw Error('配置读取失败')
        return JSON.parse(sessionStorage.getItem('ply2.test.extensions'))??{revision:0,config:{skills:[],servers:[]}}
      }
      if(method==='save_extensions'){
        if(window.failExtensionSave)throw Error('配置保存失败')
        const revision=JSON.parse(sessionStorage.getItem('ply2.test.extensions'))?.revision??0
        if(revision!==args.expected)throw Error('stale extension write')
        sessionStorage.setItem('ply2.test.extensions',JSON.stringify({revision:revision+1,config:args.config}))
        return revision+1
      }
      if(method==='load'){
        const data=sessionStorage.getItem(key)
        return data?{data,revision:Number(sessionStorage.getItem(revisionKey))}:null
      }
      if(method==='save'){
        const revision=Number(sessionStorage.getItem(revisionKey))
        if(revision!==args.expected)throw Error('stale write')
        sessionStorage.setItem(key,args.data)
        sessionStorage.setItem(revisionKey,String(revision+1))
        return revision+1
      }
      if(method==='run_auto_tests')return {runner:'',passed:false,output:'没有找到可自动执行的测试',unavailable:true}
      if(method==='agent_availability')return {Codex:true,Claude:true}
      if(method==='save_chat_image'){
        sessionStorage.setItem(key+'.image.'+args.id,args.data)
        return
      }
      if(method==='read_chat_image')return sessionStorage.getItem(key+'.image.'+args.id)
      if(method==='ask'){
        if(!args.prompt.startsWith('请根据以下需求拟定简体中文产品方案和技术方案。'))return '已收到：'+args.prompt
        const {content}=JSON.parse(args.prompt.slice(args.prompt.lastIndexOf('\n')+1))
        return JSON.stringify({
          title:content.split(/\r?\n/)[0],
          goal:content,
          criteria:['核对需求的预期行为。'],
          implementation:'确认项目入口，保留已有行为。',
          verification:['验证「'+content.replace(/\s+/g,' ')+'」并记录结果。']
        })
      }
      if(method==='choose_project')return window.desktopProject??null
      if(method==='finish_project')return
      if(method==='prepare_git_flow')return args.roots.map((root,index)=>({
        projectId:'p'+(index+1),projectRoot:root,workspaceRoot:root,
        mode:args.mode,defaultBranch:'main',branch:'main'
      }))
      if(method==='verify_git_flow')return
      if(method==='search_project_files'){
        return projectFiles().filter(file=>file.root===args.root&&args.paths.includes(file.path))
          .map(({path,text})=>({path,text}))
      }
      if(method==='snapshot_task_changes')return projectFiles().filter(f=>f.root===args.root&&f.text!==f.base)
        .map(f=>({root:f.root,path:f.path,head:f.head,branch:f.branch,before:f.base??'',after:f.text,status:'modified'}))
      if(method==='read_project'){
        const current=projectFiles().find(file=>file.root===args.root&&file.path===args.path)
        if(current){
          const {path,text,base,branch,head}=current
          return {path,text,base,branch,head}
        }
      }
      if(method==='write_project'){
        const files=projectFiles()
        const current=files.find(file=>file.root===args.root&&file.path===args.path)
        if(!current||current.text!==args.expected||current.head!==args.head||current.branch!==args.branch){
          if(injectConflict&&current){
            current.text=args.text
            sessionStorage.setItem(projectFilesKey,JSON.stringify(files))
          }
          throw Error('磁盘文件已变化')
        }
        current.text=args.text
        sessionStorage.setItem(projectFilesKey,JSON.stringify(files))
        return
      }
      if(method==='read_plan_file'||method==='write_plan_file'){
        const {root,path}=args
        const files=projectFiles()
        const current=files.find(file=>file.root===root&&file.path===path)
        const project=JSON.parse(sessionStorage.getItem(root))??
          (window.desktopProject?.root===root?window.desktopProject:undefined)
        const branch=project?.branch??'main'
        const head=project?.head??'12345678'
        const source={path,text:current?.text??'',base:current?.base??'',branch,head}
        if(method==='read_plan_file')return current?source:null
        if(args.branch&&args.branch!==branch)throw Error('Git 分支已切换')
        if(args.expected?(args.expected.text!==current?.text||args.expected.head!==head):current){
          throw Error('磁盘文件已变化')
        }
        source.text=args.text
        if(current)Object.assign(current,source)
        else files.push({...source,root})
        sessionStorage.setItem(projectFilesKey,JSON.stringify(files))
        return source
      }
      if(method==='list_project'){
        const project=JSON.parse(sessionStorage.getItem(key))?.projects?.find(item=>item.root===args.root)
        if(!project)throw Error('未知测试目录 '+args.root)
        const paths=projectFiles().filter(file=>file.root===args.root).map(file=>file.path)
        return {...project,branch:'main',head:'12345678',paths,truncated:false}
      }
      if(method==='import_file'){
        const result=window.desktopImport??null
        delete window.desktopImport
        return result
      }
      if(method==='export_file')return true
      throw Error('未模拟 IPC 命令 '+method)
    }}}
  },{key:workspaceKey,projectFilesKey,injectConflict})
  await page.goto(pathToFileURL(resolve(process.env.PLY2_DIST??'dist','index.html')).href)
}

export function savedWorkspace(page){
  return page.evaluate(key=>JSON.parse(sessionStorage.getItem(key)),workspaceKey)
}

export async function waitForPlans(page){
  await page.waitForFunction(key=>{
    const request=JSON.parse(sessionStorage.getItem(key))?.requests.at(-1)
    return request&&!request.needsPlan
  },workspaceKey)
}

export async function advanceFlowNode(page,request,id,next){
  await page.evaluate(id=>{
    const bridge=window.__TAURI__.core,invoke=bridge.invoke
    bridge.invoke=async(method,args)=>{
      if(method!=='ask'||args.pstack!==id)return invoke(method,args)
      bridge.invoke=invoke
      return JSON.stringify({calls:[{name:'advance_node',arguments:{summary:'本节点已完成'}}]})
    }
  },id)
  await request.locator('.sidebar-flow-row[data-node-id="'+id+'"] .sidebar-flow-run').click()
  await request.locator('.sidebar-flow-row[data-node-id="'+next+'"][data-state="current"]').waitFor()
}

export function importSource(page,path,text){
  return page.evaluate(source=>{window.desktopImport=source},{path,text,base:text})
}

// macOS dispatches contextmenu before the right mouse button is released.
export async function rightClickBeforeRelease(page,target){
  if(process.platform==='darwin')return target.click({button:'right'})
  await target.scrollIntoViewIfNeeded()
  const rect=await target.boundingBox()
  const point={x:rect.x+rect.width/2,y:rect.y+rect.height/2}
  await page.mouse.move(point.x,point.y)
  await page.mouse.down({button:'right'})
  try{
    await target.evaluate((element,{x,y})=>{
      const nativeEvent=event=>{
        if(!event.isTrusted)return
        event.preventDefault()
        event.stopImmediatePropagation()
        document.removeEventListener('contextmenu',nativeEvent,true)
      }
      document.addEventListener('contextmenu',nativeEvent,{capture:true,signal:AbortSignal.timeout(5000)})
      document.elementFromPoint(x,y).dispatchEvent(new MouseEvent('contextmenu',{
        bubbles:true,cancelable:true,button:2,buttons:2,clientX:x,clientY:y
      }))
    },point)
  }finally{
    await page.mouse.up({button:'right'})
  }
}

export async function openRequestWorkspace(page,title){
  const row=page.locator('.sidebar-request-header .req').and(page.getByTitle(title,{exact:true}))
  await row.click({button:'right'})
  const menu=page.getByRole('menu',{name:title,exact:true})
  await menu.getByRole('menuitem',{name:'工作空间配置',exact:true}).click()
  const workspace=page.getByRole('dialog',{name:'工作空间配置',exact:true})
  await workspace.getByText(title,{exact:true}).waitFor()
  return workspace
}

export async function associateChatProject(page,name='fixture'){
  const root='C:/test/ply2/'+name
  const button=(label,scope=page)=>scope.getByRole('button',{name:label,exact:true})
  const row=page.locator('.sidebar-chat-row.active')
  await row.locator('[aria-haspopup=dialog]').click()
  const associations=page.getByRole('dialog',{name:'关联项目',exact:true})
  await page.evaluate(project=>{window.desktopProject=project},{
    root,name,branch:'main',head:'12345678',paths:[],truncated:false
  })
  await button('添加本地项目',associations).click()
  const dialog=page.getByRole('dialog',{name:'关联 Git 项目',exact:true})
  await button('关联项目',dialog).click()
  await dialog.waitFor({state:'detached'})
  await row.locator('[aria-haspopup=dialog]').click()
  await button('移除 '+name,associations).waitFor()
  await page.keyboard.press('Escape')
  return root
}
