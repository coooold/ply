import assert from 'node:assert/strict'
import {launchBrowser} from './diagnostics/evidence.mjs'
import {openDesktop,rightClickBeforeRelease} from './desktop-fixture.mjs'

const browser=await launchBrowser()
try{
  const page=await browser.newPage({viewport:{width:1280,height:800},permissions:['clipboard-read','clipboard-write']})
  page.setDefaultTimeout(5000)
  const errors=[]
  page.on('pageerror',error=>errors.push(error.message))
  await openDesktop(page)
  await page.evaluate(()=>{
    const files={'index.ts':'const value = calculate()\n\nneedle','src/lib.ts':'export function calculate() { return 1 }'}
    window.desktopProject={name:'menu-fixture',root:'C:/tmp/menu-fixture',branch:'main',head:'123',
      paths:Object.keys(files),truncated:false,changes:[]}
    const {invoke}=window.__TAURI__.core
    window.__TAURI__.core.invoke=async(method,args)=>{
      if(method==='read_project')return {text:files[args.path],base:files[args.path],path:args.path,head:'123',branch:'main'}
      if(method==='lsp_request'){
        window.desktopCalls.push({method,args})
        if(args.kind==='definition')return [{path:'src/lib.ts',line:0,character:16}]
        if(args.kind==='completion')return [{label:'menuCompletion',kind:6}]
        return []
      }
      return invoke(method,args)
    }
  })

  const button=name=>page.getByRole('button',{name,exact:true})
  const file=name=>page.locator('.ide-file-tree').getByRole('button',{name,exact:true})
  const source=name=>page.getByRole('textbox',{name,exact:true})
  const editor=source('index.ts')
  const menu=page.getByRole('menu',{name:'编辑器操作'})
  const item=name=>menu.getByRole('menuitem',{name,exact:true})
  const lines=page.locator('.cm-line')
  const value=line=>lines.nth(line).innerText()
  const rightClick=element=>element.click({button:'right'})
  const openKeyboard=async(key='Shift+F10')=>{
    await editor.press(key)
    await menu.waitFor()
  }

  await button('添加本地项目').click()
  await button('添加项目').click()
  await file('index.ts').click()
  await editor.press('ControlOrMeta+Home')
  await editor.press('Shift+End')
  const call=lines.first().getByText('calculate',{exact:true})
  await rightClickBeforeRelease(page,call)
  await item('复制').click()
  assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),'const value = calculate()')
  await rightClick(call)
  await item('剪切').click()
  assert.equal((await value(0)).trim(),'')
  await openKeyboard()
  assert.ok(await item('转到定义').isDisabled())
  assert.ok(await item('撤销').isEnabled())
  await item('撤销').click()
  assert.equal(await value(0),'const value = calculate()')
  await openKeyboard('ContextMenu')
  await item('重做').click()
  assert.equal((await value(0)).trim(),'')
  await openKeyboard()
  await item('粘贴').click()
  await page.waitForFunction(()=>document.querySelector('.cm-line').textContent==='const value = calculate()')
  await openKeyboard()
  await item('切换注释').click()
  assert.equal(await value(0),'// const value = calculate()')
  await editor.press('ControlOrMeta+/')
  assert.equal(await value(0),'const value = calculate()')

  await editor.press('ControlOrMeta+Home')
  for(let i=0;i<17;i++)await editor.press('ArrowRight')
  await openKeyboard()
  assert.equal(await item('转到定义').evaluate(node=>node===document.activeElement),true)
  await page.keyboard.press('ArrowDown')
  assert.equal(await item('转到声明').evaluate(node=>node===document.activeElement),true)
  assert.match(await item('转到声明').getAttribute('title'),/抽象类或接口/)
  await page.keyboard.press('End')
  assert.equal(await item('转到行').evaluate(node=>node===document.activeElement),true)
  await page.keyboard.press('Escape')
  await menu.waitFor({state:'hidden'})
  assert.equal(await editor.evaluate(node=>node===document.activeElement),true)

  await editor.press('Control+g')
  const lineField=page.getByLabel('跳转到行')
  await lineField.fill('3')
  await lineField.press('Enter')
  assert.equal(await page.locator('.cm-activeLine').innerText(),'needle')
  await editor.press(process.platform==='darwin'?'Alt+Meta+f':'Control+h')
  const find=page.locator('.cm-search [name=search]')
  const replacement=page.locator('.cm-search [name=replace]').filter({visible:true}).first()
  assert.equal(await replacement.evaluate(node=>node===document.activeElement),true)
  await find.fill('needle')
  await replacement.fill('updated')
  await button('全部替换').click()
  assert.equal(await value(2),'updated')
  await button('关闭查找').click()

  await editor.press('Control+g')
  await lineField.fill('2')
  await lineField.press('Enter')
  await openKeyboard()
  await item('代码补全').click()
  await page.getByRole('option',{name:/menuCompletion/}).waitFor()
  await page.keyboard.press('Escape')

  await rightClick(call)
  const beforeDefinition=await page.evaluate(()=>window.desktopCalls.length)
  await item('转到定义').click()
  await source('src/lib.ts').and(page.locator(':focus')).waitFor()
  const definition=await page.evaluate(start=>window.desktopCalls.slice(start).find(call=>call.args?.kind==='definition').args,beforeDefinition)
  assert.equal(definition.line,0)
  assert.ok(definition.character>=14&&definition.character<=23)
  await page.keyboard.press('Alt+ArrowLeft')
  await editor.waitFor()

  await page.setViewportSize({width:900,height:450})
  await rightClick(lines.last())
  assert.ok(await menu.evaluate(element=>{
    const {left,top,right,bottom}=element.getBoundingClientRect()
    return left>=4&&top>=4&&right<=innerWidth-4&&bottom<=innerHeight-4&&element.scrollHeight>element.clientHeight
  }))
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await lineField.waitFor()
  await page.keyboard.press('Escape')
  await openKeyboard()
  await page.mouse.click(8,8)
  await menu.waitFor({state:'hidden'})
  assert.deepEqual(errors,[])
  console.log('PASS 编辑器右键定位、保留选区、剪贴与撤销重做、快捷键、窄窗口及键盘菜单')
}finally{await browser.close()}
