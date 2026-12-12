import assert from 'node:assert/strict'
import {projectTree, readDisk} from '../fixtures/scenario-desktop.mjs'

export async function assertDiskText(page,root,path,expected){
  assert.equal(await readDisk(page,root,path),expected,'磁盘内容与预期不符 · '+root+'/'+path)
}

export async function assertNoViewportOverflow(page){
  const {width,height}=page.viewportSize()
  const documentFits=await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth&&
    document.documentElement.scrollHeight<=innerHeight)
  assert.ok(documentFits,'窗口内容必须在工作区各自的面板中滚动')
  for(const panel of [page.locator('.workspace-sidebar'),projectTree(page),page.getByRole('region',{name:'工作区',exact:true})]){
    const box=await panel.boundingBox()
    assert.ok(box&&box.x>=0&&box.y>=0&&box.x+box.width<=width&&box.y+box.height<=height,
      '工作区面板必须完整显示')
  }
}
