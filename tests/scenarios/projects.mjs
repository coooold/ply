import assert from 'node:assert/strict'
import {openDesktop, savedWorkspace} from '../desktop-fixture.mjs'
import {assertNoViewportOverflow} from '../assertions/scenario-state.mjs'
import {button, chooseProject, desktopCalls, editor, projectFixture, projectTree, tab} from '../fixtures/scenario-desktop.mjs'

export async function emptyWorkspace({page,step}){
  const tree=projectTree(page)
  await step('打开全新的工作区',async()=>{
    await openDesktop(page)
    await page.getByRole('heading',{name:'本地工作区',exact:true}).waitFor()
    await tree.getByText('尚未添加项目',{exact:true}).waitFor()
    assert.equal(await page.getByRole('tab').count(),0)
    assert.equal(await page.locator('.sidebar-request').count(),0)
    assert.ok(await button(tree,'添加本地项目').isEnabled())
    assert.equal((await desktopCalls(page,'list_project')).length,0)
    await assertNoViewportOverflow(page)
  })
  await step('用双击 Shift 搜索空工作区',async()=>{
    await page.keyboard.press('Shift')
    await page.keyboard.press('Shift')
    const search=page.getByRole('dialog',{name:'全局搜索',exact:true})
    await search.getByRole('combobox',{name:'全局搜索',exact:true}).fill('src/not-found.ts')
    await search.getByText('没有匹配项',{exact:true}).waitFor()
    await page.keyboard.press('Escape')
    await search.waitFor({state:'hidden'})
  })
}

export async function multipleProjects({page,step}){
  const path='src/value.ts'
  const web=projectFixture('web',{[path]:'export const target = "web"\n'})
  const api=projectFixture('api',{[path]:'export const target = "api"\n'})
  const group=name=>projectTree(page).locator('.ide-file-group').filter({has:button(page,name)})
  await step('添加有同名文件的两个项目',async()=>{
    await openDesktop(page)
    await chooseProject(page,web)
    await chooseProject(page,api)
    const {projects}=await savedWorkspace(page)
    assert.deepEqual(projects.map(p=>p.root).sort(),[api.project.root,web.project.root])
  })
  await step('分别打开同名文件并按项目切换',async()=>{
    for(const {project,files} of [web,api]){
      await button(group(project.name),'src').click()
      await button(group(project.name),'value.ts').click()
      await editor(page).filter({hasText:files[path].trim()}).waitFor()
    }
    const webTab=tab(page,'web / '+path)
    const apiTab=tab(page,'api / '+path)
    await webTab.click()
    await editor(page).filter({hasText:web.files[path].trim()}).waitFor()
    assert.equal(await webTab.getAttribute('aria-selected'),'true')
    assert.equal(await apiTab.getAttribute('aria-selected'),'false')
    const reads=await desktopCalls(page,'read_project')
    for(const {root} of [web.project,api.project])assert.ok(reads.some(call=>call.root===root&&call.path===path))
  })
}

export async function largeFileTree({page,step}){
  const path='zz-src/deep/target.ts'
  const source='export const target = 1\n'
  const directories=Object.fromEntries(Array.from({length:160},(_,index)=>[
    'module-'+String(index).padStart(3,'0')+'/fixture.ts','export const moduleIndex = '+index+'\n'
  ]))
  const fixture=projectFixture('large-tree',{...directories,[path]:source})
  const tree=projectTree(page)
  const target=button(tree,'target.ts')
  const folder=button(tree,'zz-src')
  await step('打开包含 160 个模块目录的项目',async()=>{
    await openDesktop(page)
    await chooseProject(page,fixture)
    await button(tree,'module-159').waitFor()
    assert.ok(await tree.evaluate(el=>el.scrollHeight>el.clientHeight))
    await assertNoViewportOverflow(page)
  })
  await step('从树底部打开文件并通过定位恢复折叠路径',async()=>{
    await folder.click()
    await button(tree,'deep').click()
    await target.click()
    await editor(page).filter({hasText:source.trim()}).waitFor()
    await folder.click()
    await target.waitFor({state:'detached'})
    await tree.evaluate(el=>{el.scrollTop=0})
    await button(tree,'定位当前文件').click()
    await target.waitFor()
    await page.waitForFunction(()=>document.activeElement?.textContent==='target.ts')
    assert.equal(await target.getAttribute('aria-current'),'page')
    assert.ok(await tree.evaluate(el=>el.scrollTop>0))
    const heading=await tree.locator('.ide-file-heading').boundingBox()
    const row=await target.boundingBox()
    assert.ok(row.y>=heading.y+heading.height,'定位的文件必须显示在树标题下方')
  })
}
