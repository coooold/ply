import assert from 'node:assert/strict'
import {launchBrowser} from './diagnostics/evidence.mjs'
import {openDesktop,savedWorkspace} from './desktop-fixture.mjs'

const browser=await launchBrowser()
try{
  const page=await browser.newPage({viewport:{width:1280,height:800}})
  page.setDefaultTimeout(5000)
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  await openDesktop(page)
  const file=name=>page.locator('.ide-file-tree').getByRole('button',{name,exact:true})
  const button=name=>page.getByRole('button',{name,exact:true})
  const source=name=>page.getByRole('textbox',{name,exact:true})
  const lines=page.locator('.cm-line')
  const cursor=async()=>{
    await page.locator('.cm-content:focus').waitFor()
    return page.evaluate(()=>{
      const selection=getSelection(),range=document.createRange()
      const node=selection.focusNode
      const line=(node.nodeType===Node.ELEMENT_NODE?node:node.parentElement).closest('.cm-line')
      range.selectNodeContents(line)
      range.setEnd(node,selection.focusOffset)
      return [line.textContent,range.toString().length]
    })
  }
  await page.evaluate(()=>{
    const files={
      'index.ts':"// 🧩\r\nconst value = calc",
      'src/lib.ts':'// library\nexport function calculate() { return 1 }',
      'main.go':'package main\nfunc calculate() {}\nfunc main() { calculate() }',
      'main.php':'<?php\n$result = new Price();\n$result->'
    }
    window.desktopProject={name:'demo',root:'C:/tmp/demo',branch:'main',head:'123',
      paths:Object.keys(files),truncated:false,changes:[{path:'index.ts',index:' ',worktree:'M'}]}
    const {invoke}=window.__TAURI__.core
    window.__TAURI__.core.invoke=async(method,args)=>{
      if(method==='read_project')return {text:files[args.path],base:files[args.path],path:args.path,head:'123',branch:'main'}
      if(method==='lsp_status')return Object.fromEntries(['js','php','go'].map(id=>[id,{installed:true}]))
      if(method!=='lsp_request')return invoke(method,args)
      window.desktopCalls.push({method,args})
      if(args.path==='main.go')throw Error('服务未安装')
      if(args.kind==='definition'){
        if(window.hold)await new Promise(resolve=>{window.release=resolve})
        return [{path:'src/lib.ts',line:1,character:16}]
      }
      if(args.path==='main.php')return [{label:'getAmount',kind:2,insertText:'getAmount()'}]
      return {items:[{
        label:'calculate',kind:3,detail:'(): number',
        textEdit:{range:{start:{line:1,character:14},end:{line:1,character:18}},newText:'calculate()'},
        additionalTextEdits:[{range:{start:{line:0,character:0},end:{line:0,character:0}},newText:"import { calculate } from './src/lib'\n"}]
      }]}
    }
  })
  await button('添加本地项目').click()
  await button('添加项目').click()
  await file('index.ts').click()
  await source('index.ts').press('ControlOrMeta+End')
  await page.keyboard.press('Control+Space')
  const candidate=page.getByRole('option').filter({hasText:'calculate'})
  await candidate.waitFor()
  await page.waitForTimeout(100)
  await page.keyboard.press('Tab')
  await page.waitForFunction(()=>document.querySelector('.cm-content').innerText.includes('calculate()'))
  const draft="import { calculate } from './src/lib'\r\n// 🧩\r\nconst value = calculate()"
  assert.equal((await savedWorkspace(page)).editor.tabs[0].draft,draft)
  assert.deepEqual(await cursor(),['const value = calculate()',25])
  for(let i=0;i<5;i++)await page.keyboard.press('ArrowLeft')
  await page.keyboard.press('F12')
  await source('src/lib.ts').waitFor()
  await page.waitForFunction(()=>document.querySelector('.cm-activeLine')?.textContent.includes('export'))
  assert.deepEqual(await cursor(),['export function calculate() { return 1 }',16])
  const args=await page.evaluate(()=>window.desktopCalls.find(x=>x.args?.kind==='definition').args)
  assert.deepEqual(args,{kind:'definition',root:'C:/tmp/demo',path:'index.ts',text:draft.replaceAll('\r\n','\n'),line:2,character:20})
  await page.keyboard.press('Alt+ArrowLeft')
  await source('index.ts').waitFor()
  await page.waitForFunction(()=>document.querySelector('.cm-activeLine')?.textContent.includes('value'))
  assert.deepEqual(await cursor(),['const value = calculate()',20])
  await lines.last().getByText('calculate',{exact:true}).click({modifiers:['ControlOrMeta']})
  await source('src/lib.ts').waitFor()
  await button('返回跳转前的位置').click()
  await source('index.ts').waitFor()
  await page.evaluate(()=>{window.hold=true})
  await button('转到定义').click()
  await page.waitForFunction(()=>window.release)
  await file('main.go').click()
  await source('main.go').waitFor()
  await page.evaluate(()=>window.release())
  await source('main.go').press('ControlOrMeta+End')
  for(let i=0;i<7;i++)await page.keyboard.press('ArrowLeft')
  await page.keyboard.press('F12')
  await page.waitForFunction(()=>document.querySelector('.cm-activeLine')?.textContent.includes('func calculate'))
  assert.deepEqual(await cursor(),['func calculate() {}',5])
  await page.keyboard.press('ControlOrMeta+End')
  await page.keyboard.press('Enter')
  await page.keyboard.insertText('calcu')
  await button('代码补全').click()
  await candidate.waitFor()
  await page.keyboard.press('Escape')
  await file('main.php').click()
  await source('main.php').press('ControlOrMeta+End')
  await page.keyboard.type('get')
  await page.getByRole('option').filter({hasText:'getAmount'}).waitFor()
  await page.waitForTimeout(100)
  await page.screenshot({path:'.cache/ide-completion.png'})
  await page.keyboard.press('Enter')
  assert.equal(await lines.last().innerText(),'$result->getAmount()')
  await page.keyboard.press('Shift')
  await page.keyboard.press('Shift')
  await page.getByPlaceholder('搜索文件、符号、需求、任务和视图').fill('LSP')
  await page.keyboard.press('Enter')
  await page.getByRole('region',{name:'PHP'}).waitFor()
  await page.keyboard.press('Escape')
  assert.deepEqual(errors,[])
  console.log('PASS 定义与返回、跨文件草稿、延迟应答、自动补全与导入、本地回退、搜索语言设置')
}finally{await browser.close()}
