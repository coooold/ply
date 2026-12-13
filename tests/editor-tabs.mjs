import assert from 'node:assert/strict'
import {launchBrowser} from './diagnostics/evidence.mjs'
import {openDesktop,waitForPlans,workspaceKey} from './desktop-fixture.mjs'

const sourceName='regional-pricing-rules-with-tax-and-conversion.go'
const longText=Array.from({length:160},(_,i)=>`// Row ${String(i+1).padStart(3,'0')}${' '.repeat(75)}end`).join('\n')
const browser=await launchBrowser()
try{
  const page=await browser.newPage({viewport:{width:980,height:620}})
  const errors=[]
  page.on('pageerror',error=>errors.push(error.message))
  page.setDefaultTimeout(4000)
  await openDesktop(page)

  const button=name=>page.getByRole('button',{name,exact:true})
  const file=name=>page.locator('.ide-file-tree').getByRole('button',{name,exact:true})
  const tab=name=>page.getByRole('tab',{name,exact:true})
  const more=page.getByRole('combobox',{name:'更多文件'})
  const source=name=>page.getByRole('textbox',{name,exact:true})
  const scroller=page.locator('.cm-scroller')
  async function assertPosition(position){
    await page.waitForFunction(([top,left])=>{
      const element=document.querySelector('.cm-scroller')
      return element&&Math.abs(element.scrollTop-top)<=1&&Math.abs(element.scrollLeft-left)<=1
    },position)
    assert.match(await page.locator('.cm-activeLine').innerText(),/Row 076/)
  }

  await button('新建需求').click()
  await page.getByLabel('需求内容或链接').fill('价格规则')
  await button('创建需求').click()
  await waitForPlans(page)
  await page.evaluate(({key,sourceName,longText})=>{
    const w=JSON.parse(sessionStorage.getItem(key))
    w.requests[0].documents=[['types.go','package pricing'],[sourceName,longText]].map(([path,text])=>({name:'pricing',path,source:{path,text,base:text}}))
    sessionStorage.setItem(key,JSON.stringify(w))
  },{key:workspaceKey,sourceName,longText})
  await page.reload()
  await file('types.go').click()
  await file('technical.md').click()
  await file('product.md').click()
  assert.equal(await file('product.md').getAttribute('aria-current'),'page')
  await file(sourceName).click()
  await tab(sourceName).waitFor()
  await more.waitFor()
  assert.equal(await page.getByRole('tablist',{name:'编辑器标签'}).count(),1)

  await source(sourceName).focus()
  await source(sourceName).press('ControlOrMeta+Alt+g')
  await page.getByLabel('跳转到行').fill('76')
  await page.getByLabel('跳转到行').press('Enter')
  await page.waitForFunction(()=>document.querySelector('.cm-activeLine')?.textContent.includes('076')&&
    document.querySelector('.cm-scroller')?.scrollTop>0)
  await scroller.evaluate(element=>{element.scrollLeft=158})
  const position=await scroller.evaluate(element=>[element.scrollTop,element.scrollLeft])
  assert.ok(position[0]>0&&position[1]>0)

  await more.selectOption('2')
  await tab('technical.md').waitFor()
  assert.equal(await tab('technical.md').getAttribute('aria-selected'),'true')
  await tab('technical.md').press('ArrowLeft')
  assert.equal(await tab('types.go').getAttribute('aria-selected'),'true')
  await tab('types.go').press('End')
  await assertPosition(position)

  await file('types.go').click()
  await source('types.go').waitFor()
  assert.equal(await file('types.go').getAttribute('aria-current'),'page')
  await file(sourceName).click()
  assert.equal(await file(sourceName).getAttribute('aria-current'),'page')
  await assertPosition(position)
  assert.deepEqual(errors,[])
  console.log('PASS 工作区文档，窄窗口标签溢出、键盘切换、跨视图和文件恢复光标与滚动位置')
}finally{await browser.close()}
