import assert from 'node:assert/strict'
import {launchBrowser} from './diagnostics/evidence.mjs'
import {openDesktop} from './desktop-fixture.mjs'

const browser=await launchBrowser()
try{
  const page=await browser.newPage({viewport:{width:1280,height:800}})
  page.setDefaultTimeout(4000)
  const errors=[]
  page.on('pageerror',error=>errors.push(error.message))
  await openDesktop(page)
  await page.evaluate(()=>{
    const files={
      'main.ts':[
        'interface Shape { area(): number }',
        'class Square implements Shape { area() { return 1 } }',
        'class Circle implements Shape { area() { return 3 } }',
        'const shape: Shape = new Square()',
        'shape.area()',
        'const result = shape.area()'
      ].join('\n'),
      'other.ts':'function example() {\n  const value = 0\n  return value\n}\nexample()'
    }
    window.desktopProject={name:'shapes',root:'C:/tmp/shapes',branch:'main',head:'234',
      paths:Object.keys(files),truncated:false,changes:[]}
    const {invoke}=window.__TAURI__.core
    window.__TAURI__.core.invoke=async(method,args)=>{
      if(method==='read_project')return {text:files[args.path],base:files[args.path],path:args.path,head:'234',branch:'main'}
      if(method==='lsp_request'){
        if(window.hold)await new Promise(resolve=>{window.release=resolve})
        return []
      }
      return invoke(method,args)
    }
  })
  const button=name=>page.getByRole('button',{name,exact:true})
  const file=name=>page.locator('.ide-file-tree').getByRole('button',{name,exact:true})
  const press=key=>page.keyboard.press(key)
  const line=i=>page.locator('.cm-line').nth(i)
  const active=i=>line(i).and(page.locator('.cm-activeLine')).waitFor()
  const point=async(i,button)=>{
    const {x,y}=await line(i).evaluate(row=>{
      const walker=document.createTreeWalker(row,NodeFilter.SHOW_TEXT)
      while(walker.nextNode()){
        const node=walker.currentNode,from=node.nodeValue.indexOf('area')
        if(from<0)continue
        const range=new Range()
        range.setStart(node,from)
        range.setEnd(node,from+4)
        const rect=range.getBoundingClientRect()
        return {x:rect.x+rect.width/2,y:rect.y+rect.height/2}
      }
    })
    if(button)await page.mouse.click(x,y,{button})
    else await page.mouse.move(x,y)
  }
  const hover=page.getByRole('group',{name:'符号导航'})
  const options=page.getByRole('listbox')
  const item=name=>page.getByRole('menuitem',{name,exact:true})
  await button('添加本地项目').click()
  await button('添加项目').click()
  await file('main.ts').click()
  await point(4)
  await hover.waitFor()
  assert.match(await hover.innerText(),/转到定义/)
  assert.equal(await page.locator('.cm-navigation-link').innerText(),'area')
  await page.screenshot({path:'.cache/editor-navigation.png'})
  await hover.getByRole('button').click()
  await active(0)
  assert.equal(await page.locator('.cm-jump-target').innerText(),'area')
  await press('ControlOrMeta+F12')
  await options.waitFor()
  assert.equal(await options.getByRole('option').count(),2)
  assert.match(await options.getByRole('option').nth(1).innerText(),/class Circle/)
  await page.screenshot({path:'.cache/editor-choices.png'})
  await press('ArrowDown')
  await press('Enter')
  await active(2)
  await press('Alt+ArrowLeft')
  await active(0)
  await press('Alt+ArrowRight')
  await active(2)
  await page.keyboard.down('ControlOrMeta')
  await point(1)
  await hover.waitFor()
  await page.keyboard.up('ControlOrMeta')
  assert.match(await hover.innerText(),/转到声明（抽象）/)
  await point(1,'right')
  await item('转到声明').click()
  await active(0)
  await press('Shift+F12')
  await options.waitFor()
  await press('Escape')
  await options.waitFor({state:'detached'})
  await page.evaluate(()=>{window.hold=true})
  await point(4,'left')
  await press('F12')
  await page.getByText('正在查找定义…',{exact:true}).waitFor()
  await press('Escape')
  await page.evaluate(()=>{window.hold=false;window.release()})
  await active(4)
  await page.locator('.editor-navigation').waitFor({state:'detached'})
  await press('ControlOrMeta+End')
  await press('Enter')
  await page.keyboard.type('(')
  assert.equal(await line(6).innerText(),'()')
  await file('other.ts').click()
  await page.getByTitle('折叠代码',{exact:true}).first().click()
  await page.locator('.cm-foldPlaceholder').waitFor()
  await file('main.ts').click()
  await page.getByRole('textbox',{name:'main.ts',exact:true}).press('ControlOrMeta+z')
  assert.equal((await page.locator('.cm-content').innerText()).includes('\n()'),false)
  await file('other.ts').click()
  await page.locator('.cm-foldPlaceholder').waitFor()
  await page.locator('.cm-foldPlaceholder').click()
  await page.locator('.editor-status button').click()
  await page.getByLabel('跳转到行').fill('3')
  await press('Enter')
  await active(2)
  await line(1).click({modifiers:['Alt']})
  assert.match(await page.locator('.editor-status button').innerText(),/2 处选区/)
  const tab=page.getByRole('tab',{name:'other.ts'})
  await tab.click({button:'middle'})
  await tab.waitFor({state:'detached'})
  assert.deepEqual(errors,[])
  console.log('PASS 符号悬停提示、抽象和多实现、引用、落点、前进后退、取消导航、括号补全与跨标签撤销')
}finally{await browser.close()}


