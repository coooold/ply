import assert from 'node:assert/strict'
import {chromium} from 'playwright'
import {openDesktop} from '../tests/desktop-fixture.mjs'
import {scenarios} from '../tests/scenarios/index.mjs'
import {
  appendCode, button, changeDisk, chooseProject, composer, editor, projectFixture, projectTree,
  readDisk, tab
} from '../tests/fixtures/scenario-desktop.mjs'

const path = 'src/value.ts'
const fixture = projectFixture('orders')
const original = fixture.files[path]
const draft = '// 本地订单草稿'

async function openProject(page) {
  await openDesktop(page)
  await chooseProject(page, fixture)
  const tree = projectTree(page)
  return {tree, folder: button(tree, 'src'), file: button(tree, 'value.ts')}
}

async function saveConflict(page) {
  const {folder, file} = await openProject(page)
  await folder.click()
  await file.click()
  await editor(page).filter({hasText: original.trim()}).waitFor()
  await appendCode(page, draft)
  const external = 'export const value = 2\n// 外部订单更新\n'
  await changeDisk(page, fixture.project.root, path, external)
  await button(page, '保存').click()
  const alert = page.getByText(/磁盘文件已变化/)
  await alert.or(page.getByText('已保存 ' + path, {exact: true})).waitFor()
  assert.equal(await readDisk(page, fixture.project.root, path), external,
    'E01 保存冲突必须保留外部文件内容')
  await alert.waitFor()
  assert.match(await editor(page).innerText(), new RegExp(draft))
  assert.ok(await button(page, '保存').isEnabled())
}

async function treeKeyboard(page) {
  const {folder, file} = await openProject(page)
  await folder.press('ArrowRight')
  await file.waitFor()
  await folder.press('ArrowRight')
  assert.ok(await file.evaluate(el => el === document.activeElement))
  await page.keyboard.press('Enter')
  await editor(page).filter({hasText: original.trim()}).waitFor()
  await file.press('ArrowLeft')
  assert.ok(await folder.evaluate(el => el === document.activeElement), 'E02 文件的左方向键必须聚焦父文件夹')
  await page.keyboard.press('ArrowLeft')
  await file.waitFor({state: 'hidden'})
  assert.equal(await tab(page, 'value.ts').getAttribute('aria-selected'), 'true')
  await page.keyboard.press('ArrowRight')
  await file.waitFor()
  assert.equal(await file.getAttribute('aria-current'), 'page')
}

async function compactLayout(page) {
  await openDesktop(page)
  await chooseProject(page, fixture)
  await button(page, '新建会话').click()
  // Use a linked project so all three panels remain populated in the same work context.
  await button(page, '管理关联项目 新会话').click()
  const associations = page.getByRole('dialog', {name: '关联项目', exact: true})
  await associations.getByLabel('关联已有项目').selectOption(fixture.project.root)
  await page.keyboard.press('Escape')
  const tree = projectTree(page)
  await tree.waitFor()
  const work = page.getByRole('region', {name: '工作区', exact: true})
  for (const [width, height] of [[980,620],[1280,800]]) {
    await page.setViewportSize({width, height})
    const [workBox, treeBox] = await Promise.all([work.boundingBox(), tree.boundingBox()])
    assert.ok(treeBox.width < workBox.width && treeBox.x + treeBox.width < width, 'E07 文件树应保留编辑器的可见空间')
    const folder = button(tree, 'src')
    if (await folder.getAttribute('aria-expanded') === 'false') await folder.click()
    await button(tree, 'value.ts').click()
    await editor(page).filter({hasText: original.trim()}).waitFor()
    const editorBox = await page.getByRole('tabpanel').boundingBox()
    assert.ok(editorBox.width > 100 && editorBox.x + editorBox.width <= width)
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth &&
      document.documentElement.scrollHeight <= innerHeight))
    await button(page, '发送设置').click()
    const settings = page.getByRole('group', {name: '发送设置', exact: true})
    const [menu, chat] = await Promise.all([settings.boundingBox(), page.locator('.chat').boundingBox()])
    assert.ok(menu.x >= chat.x && menu.x + menu.width <= workBox.x && menu.y >= 0 && menu.y + menu.height <= height)
    await page.keyboard.press('Escape')
    await settings.waitFor({state: 'hidden'})
    const message = '检查 ' + width + ' 像素窗口中的订单草稿'
    await composer(page).fill(message)
    await button(page, '发送消息').click()
    await page.getByRole('log').getByText(new RegExp('已收到：.*' + message, 's')).waitFor()
  }
}

const checks = {
  E01: saveConflict,
  E02: treeKeyboard,
  E04: page => scenarios['workspace-restore']({page, step: (_, run) => run()}),
  E07: compactLayout
}

const id = process.argv[2]
const browser = await chromium.launch()
try {
  const page = await browser.newPage({viewport: {width: 1280, height: 800}})
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  page.setDefaultTimeout(4500)
  await checks[id](page)
  assert.deepEqual(errors, [])
  console.log('PASS ' + id)
} finally {
  await browser.close()
}
