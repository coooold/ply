import assert from 'node:assert/strict'
import {launchBrowser} from './diagnostics/evidence.mjs'
import {openDesktop} from './desktop-fixture.mjs'

const browser=await launchBrowser()
try{
  const page=await browser.newPage({viewport:{width:1280,height:800}})
  page.setDefaultTimeout(5000)
  const errors=[]
  page.on('pageerror',error=>errors.push(error.message))
  await openDesktop(page)
  await page.evaluate(()=>{
    const files={'zz-src/start.ts':'export const start = 1\n'}
    const directories=new Set(['empty','zz-src',...Array.from({length:55},(_,index)=>'fixture-'+index)])
    const project={name:'demo',root:'C:/tmp/demo',branch:'work',head:'abc123',
      changes:[{path:'zz-src/start.ts',index:' ',worktree:'M'}],truncated:false}
    const listing=()=>({...project,paths:Object.keys(files),directories:[...directories]})
    window.desktopProject=listing()
    const {invoke}=window.__TAURI__.core
    window.__TAURI__.core.invoke=async(method,args)=>{
      if(method==='choose_project')return listing()
      if(method==='list_project')return listing()
      if(method==='read_project'||method==='read_project_diff'){
        return {path:args.path,text:files[args.path],base:'',branch:project.branch,head:project.head}
      }
      if(method==='create_project_entry'){
        window.desktopCalls.push({method,args})
        const {branch,root,path,directory}=args
        if(root!==project.root||branch!==project.branch)throw Error('Git 分支已切换')
        if(path in files||directories.has(path))throw '该名称已存在'
        const parts=path.split('/')
        const filename=parts.pop()
        parts.forEach((_,index)=>directories.add(parts.slice(0,index+1).join('/')))
        if(directory)directories.add(path)
        else files[path]=''
        return
      }
      return invoke(method,args)
    }
  })
  const tree=page.getByRole('complementary',{name:'项目文件'})
  const button=(name,scope=page)=>scope.getByRole('button',{name,exact:true})
  const entry=name=>button(name,tree)
  const menuitem=name=>page.getByRole('menuitem',{name,exact:true})
  const textbox=name=>page.getByRole('textbox',{name,exact:true})
  const calls=()=>page.evaluate(()=>window.desktopCalls.filter(call=>call.method==='create_project_entry').map(call=>call.args))
  const focused=locator=>locator.evaluate(element=>document.activeElement===element)

  await button('添加本地项目').click()
  await button('添加项目').click()
  await entry('empty').waitFor()
  assert.equal(await entry('定位当前文件').isDisabled(),true)

  await entry('新建文件夹').click()
  const folderInput=textbox('新建文件夹名称')
  await folderInput.waitFor()
  assert.ok(await focused(folderInput))
  await folderInput.fill('notes/archive')
  await folderInput.press('Enter')
  await entry('archive').waitFor()
  assert.equal(await entry('archive').getAttribute('aria-expanded'),'false')
  assert.ok(await focused(entry('archive')))
  await entry('新建文件').click()
  assert.equal(await textbox('新建文件名称').getAttribute('aria-description'),'demo / notes/archive')
  await textbox('新建文件名称').press('Escape')
  assert.deepEqual((await calls())[0],{root:'C:/tmp/demo',path:'notes/archive',directory:true,branch:'work'})

  await entry('empty').click({button:'right'})
  await menuitem('新建文件').click()
  const fileInput=textbox('新建文件名称')
  await fileInput.waitFor()
  assert.equal(await fileInput.getAttribute('aria-description'),'demo / empty')
  await fileInput.fill('draft.ts')
  await fileInput.press('Escape')
  await fileInput.waitFor({state:'detached'})
  assert.equal((await calls()).length,1)

  await entry('demo').click({button:'right'})
  await menuitem('新建文件').click()
  await fileInput.fill('zz-src/start.ts')
  await fileInput.press('Enter')
  await tree.getByRole('alert').getByText('该名称已存在').waitFor()
  assert.equal(await fileInput.inputValue(),'zz-src/start.ts')
  await fileInput.fill('../outside.ts')
  await fileInput.press('Enter')
  await tree.getByRole('alert').getByText('请输入当前目录下的名称或相对路径。').waitFor()
  assert.equal((await calls()).length,2)
  await fileInput.fill('zz-src\\generated\\new.ts')
  await fileInput.press('Enter')
  const editor=textbox('zz-src/generated/new.ts')
  await editor.waitFor()
  await page.waitForFunction(()=>document.activeElement?.getAttribute('aria-label')==='zz-src/generated/new.ts')
  await entry('new.ts').waitFor()
  assert.deepEqual((await calls())[2],{root:'C:/tmp/demo',path:'zz-src/generated/new.ts',directory:false,branch:'work'})
  assert.equal(await entry('new.ts').getAttribute('aria-current'),'page')

  await entry('zz-src').click()
  await entry('new.ts').waitFor({state:'detached'})
  await tree.evaluate(element=>{element.scrollTop=0})
  await entry('定位当前文件').click()
  await entry('new.ts').waitFor()
  await page.waitForFunction(()=>document.activeElement?.textContent==='new.ts')
  assert.ok(await tree.evaluate(element=>element.scrollTop>0))
  const heading=await tree.locator('.ide-file-heading').boundingBox()
  const visibleFile=await entry('new.ts').boundingBox()
  assert.ok(visibleFile.y>=heading.y+heading.height)

  await entry('start.ts').click({button:'right'})
  await menuitem('查看 Git 差异').click()
  const diffTab=page.getByRole('tab',{name:'start.ts · Git 差异',exact:true})
  await diffTab.waitFor()
  await entry('demo').click()
  await entry('start.ts').waitFor({state:'detached'})
  await diffTab.click({button:'right'})
  await menuitem('定位当前文件').click()
  await entry('start.ts').waitFor()
  await page.waitForFunction(()=>document.activeElement?.textContent.includes('start.ts'))
  assert.equal(await entry('start.ts').getAttribute('aria-current'),'page')
  assert.equal(await diffTab.getAttribute('aria-selected'),'true')
  await entry('demo').click({button:'right'})
  await menuitem('新建文件').click()
  await fileInput.fill('notes.md')
  await fileInput.press('Enter')
  await page.locator('.markdown-body[aria-label="notes.md"]:focus').waitFor()
  assert.equal(await button('所见即所得').getAttribute('aria-pressed'),'true')
  assert.deepEqual(errors,[])
  console.log('PASS 文件树新建、空目录、嵌套路径、取消、冲突重试、文件和差异定位')
}finally{await browser.close()}
