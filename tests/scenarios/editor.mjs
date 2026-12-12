import assert from 'node:assert/strict'
import {openDesktop, workspaceKey} from '../desktop-fixture.mjs'
import {assertDiskText} from '../assertions/scenario-state.mjs'
import {
  appendCode, button, changeDisk, chooseProject, composer, createRequirement, createTask,
  desktopCalls, editor, projectFixture, projectTree, requestRow, tab, taskRow
} from '../fixtures/scenario-desktop.mjs'

const path='src/value.ts'
const original='export const value = 1\n'
const draft='// 本地编辑草稿'

async function openValue(page){
  const tree=projectTree(page)
  await button(tree,'src').click()
  await button(tree,'value.ts').click()
  await editor(page).filter({hasText:original.trim()}).waitFor()
}

export async function editorUnsaved({page,step}){
  const fixture=projectFixture('editor', {[path]:original,'other.ts':'export const other = true\n'})
  await step('编辑测试项目文件并切换标签页',async()=>{
    await openDesktop(page)
    await chooseProject(page,fixture)
    await openValue(page)
    await appendCode(page,draft)
    await button(projectTree(page),'other.ts').click()
    await editor(page).filter({hasText:'export const other'}).waitFor()
    await tab(page,'value.ts').click()
    await editor(page).filter({hasText:draft}).waitFor()
    await page.locator('.file-toolbar').getByText('未保存',{exact:true}).waitFor()
    await assertDiskText(page,fixture.project.root,path,original)
  })
  await step('尝试关闭，选择继续编辑',async()=>{
    await button(page,'关闭 value.ts').click()
    const close=page.getByRole('dialog',{name:'未保存的修改',exact:true})
    await close.getByText(path,{exact:true}).waitFor()
    await button(close,'继续编辑').click()
    await close.waitFor({state:'hidden'})
    assert.equal(await tab(page,'value.ts').getAttribute('aria-selected'),'true')
    assert.match(await editor(page).innerText(),new RegExp(draft))
    assert.equal((await desktopCalls(page,'write_project')).length,0)
  })
}

export async function editorSaveConflict({page,step}){
  const fixture=projectFixture('conflict',{[path]:original})
  const {root,branch,head}=fixture.project
  const external='export const value = 2\n// 外部更新\n'
  await step('打开文件并创建本地草稿',async()=>{
    await openDesktop(page,{injectConflict:process.env.PLY2_INJECT_CONFLICT==='1'})
    await chooseProject(page,fixture)
    await openValue(page)
    await appendCode(page,draft)
    await editor(page).filter({hasText:draft}).waitFor()
    await assertDiskText(page,root,path,original)
  })
  await step('在外部更新后尝试保存，并校验磁盘内容',async()=>{
    await changeDisk(page,root,path,external)
    await button(page,'保存').click()
    await page.getByText(/磁盘文件已变化/).waitFor()
    await assertDiskText(page,root,path,external)
    assert.match(await editor(page).innerText(),new RegExp(draft))
    await page.locator('.file-toolbar').getByText('未保存',{exact:true}).waitFor()
    assert.deepEqual(await desktopCalls(page,'write_project'),[
      {root,path,expected:original,head,text:original+draft,branch}
    ])
  })
}

export async function workspaceRestore({page,step}){
  const fixture=projectFixture('restore')
  const title='保留订单导出工作区'
  const taskName='实现订单筛选'
  const chatDraft='重新启动后继续检查订单筛选'
  await step('在需求任务中留下代码和对话草稿',async()=>{
    await openDesktop(page)
    await chooseProject(page,fixture)
    const request=await createRequirement(page,title,fixture.project.name)
    await createTask(page,request,taskName)
    await openValue(page)
    await appendCode(page,draft)
    await composer(page).fill(chatDraft)
    await page.waitForFunction(({key,title,taskName,chatDraft,draft,path})=>{
      const w=JSON.parse(sessionStorage.getItem(key))
      const request=w?.requests[w.active]
      return request?.title===title&&request.tasks.some(task=>task.name===taskName&&task.talk.draft===chatDraft)&&
        request.editor?.tabs[request.editor.active]?.path===path&&
        request.editor.tabs[request.editor.active].draft?.includes(draft)
    },{key:workspaceKey,title,taskName,chatDraft,draft,path})
  })
  await step('重新加载并核对任务、标签、草稿和文件',async()=>{
    await page.reload()
    const request=requestRow(page,title)
    const task=taskRow(request,taskName)
    await task.waitFor()
    await editor(page).filter({hasText:draft}).waitFor()
    assert.equal(await task.getAttribute('aria-current'),'true')
    assert.equal(await tab(page,'value.ts').getAttribute('aria-selected'),'true')
    assert.equal(await composer(page).inputValue(),chatDraft)
    await assertDiskText(page,fixture.project.root,path,original)
    assert.ok((await desktopCalls(page,'load')).length>0)
  })
}
