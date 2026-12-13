import assert from 'node:assert/strict'
import {editingKeys} from './fixtures/editing-keys.mjs'
import {openDesktop} from './desktop-fixture.mjs'
import {launchBrowser} from './diagnostics/evidence.mjs'
import {button,chooseProject,desktopCalls,projectFixture,projectTree,readDisk} from './fixtures/scenario-desktop.mjs'

const path='roundtrip.md'
const original='\r\n  \r\n\r\n# 交付说明 ###\r\n\r\n'+
  '* 初始项\n* [x] 已检查\n* 普通项\r\n\r\n\r\n\r\n'+
  '| 名称 | 状态 |\r\n| :--- | ---: |\r\n| 订单 | 完成 |\r\n| 发票 | 待审 |\r\n\r\n'+
  '~~~~mermaid\r\nflowchart LR\r\n  A[提交] --> B[入库]\r\n~~~~\r\n\r\n记录变更\r\n'
const fixture=projectFixture('markdown-roundtrip',{[path]:original})
const browser=await launchBrowser()
const page=await browser.newPage({viewport:{width:1280,height:800}})
const errors=[]
page.on('pageerror',error=>errors.push(error.message))
page.setDefaultTimeout(6000)
const body=page.getByRole('textbox',{name:path,exact:true})
const save=button(page,'保存')
const disk=()=>readDisk(page,fixture.project.root,path)

async function saveFile(){
  await save.click()
  await page.waitForFunction(()=>document.querySelector('button[aria-label="保存"]:disabled,button[title="保存"]:disabled'))
  return disk()
}

try{
  await openDesktop(page)
  await chooseProject(page,fixture)
  await button(projectTree(page),path).click()
  const notes=body.locator('p').filter({hasText:'记录变更'})
  await notes.click()
  await page.keyboard.press(editingKeys.lineEnd)
  await page.keyboard.insertText('！')
  await body.getByText('记录变更！',{exact:true}).waitFor()
  await page.keyboard.press('ControlOrMeta+z')
  await notes.getByText('记录变更',{exact:true}).waitFor()
  assert.ok(await save.isDisabled(),'撤销恢复逐字原文')
  assert.deepEqual(await desktopCalls(page,'write_project'),[])
  assert.equal(await disk(),original)
  await page.keyboard.press(editingKeys.redo)
  await body.getByText('记录变更！',{exact:true}).waitFor()
  const changedNotes=original.replace('记录变更','记录变更！')
  assert.equal(await saveFile(),changedNotes)

  await body.getByRole('cell',{name:'待审',exact:true}).click()
  await page.keyboard.press(editingKeys.lineEnd)
  await page.keyboard.insertText('|复核')
  const changedTable=await saveFile()
  const originalRows=changedNotes.split('\r\n')
  const changedRows=changedTable.split('\r\n')
  const editedRow=originalRows.indexOf('| 发票 | 待审 |')
  const [changedRow]=changedRows.splice(editedRow,1,originalRows[editedRow])
  assert.match(changedRow, /待审\\\|复核/)
  assert.deepEqual(changedRows,originalRows,'表格单元格改动保留其他行及原对齐线')

  await button(page,'整列居中').click()
  const centered=await saveFile()
  assert.match(centered,/\|\s*:-+\s*\|\s*:-+:\s*\|/)
  assert.equal(centered.replace(/\|\s*:-+\s*\|\s*:-+:\s*\|/,'| :--- | ---: |'),changedTable,'对齐只改分隔行')
  await body.press('ControlOrMeta+z')
  assert.equal(await saveFile(),changedTable)

  await button(body,'编辑图表').click()
  const diagram=body.locator('.ply-mermaid-source')
  await diagram.waitFor()
  await page.keyboard.press('ControlOrMeta+a')
  assert.equal(await page.evaluate(()=>getSelection().toString()),'flowchart LR\n  A[提交] --> B[入库]')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.insertText(' --> C[归档]')
  await button(body,'完成编辑').click()
  const changedDiagram=changedTable.replace('A[提交] --> B[入库]','A[提交] --> B[入库] --> C[归档]')
  assert.equal(await saveFile(),changedDiagram,'保留原 Mermaid 围栏、换行和其他块')

  await notes.click()
  await page.keyboard.press(editingKeys.lineEnd)
  await page.keyboard.press('Enter')
  await page.keyboard.insertText('# 正文内容')
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.insertText('1. 同一段的下一行')
  const saved=await saveFile()
  assert.match(saved,/\\# 正文内容<br><br>1\. 同一段的下一行/)
  await page.reload()
  const paragraph=body.locator('p').filter({hasText:'# 正文内容'})
  await paragraph.getByText('1. 同一段的下一行',{exact:false}).waitFor()
  assert.equal(await paragraph.locator('br').count(),2)
  await body.getByRole('cell',{name:'待审|复核',exact:true}).waitFor()
  await body.locator('.ply-mermaid-preview').getByText('归档',{exact:true}).waitFor()
  assert.equal(await disk(),saved)
  assert.ok(await save.isDisabled())
  assert.deepEqual(errors,[])
  console.log('PASS Markdown 项目文件的保存、撤销、最小差异及重载')
}finally{
  await browser.close()
}
