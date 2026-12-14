import assert from 'node:assert/strict'
import {test} from 'node:test'
import {seed} from '../src/data/seed.ts'
import {searchNames,searchFiles} from '../src/domain/search.ts'
import {EDITOR_THEMES} from '../src/domain/editorThemes.ts'

const options={category:'全部',scope:'',value:'',limit:2}
const document={name:'client',root:'/client',path:'src/checkout.ts'}

test('同名路径分项目，草稿覆盖项目内容，文件位置和操作别名可搜索',()=>{
  const w=seed()
  const {root,name,path}=document
  const projects=[{root,name,paths:[path]},{root:'/server',name:'server',paths:[path]}]
  w.projects=projects
  w.editor={active:0,tabs:[{...document,draft:'const dirty = 1'}]}
  const files=searchFiles(w,projects)
  assert.equal(files.length,2)
  assert.equal(files[0].text,'const dirty = 1')
  assert.equal(files[0].current,true)
  assert.equal(files[1].source.project.root,'/server')
  const [file]=searchNames(w,files,{...options,value:'checkout.ts:2:4',scope:'root:/server'})
  assert.deepEqual([file.document.root,file.line,file.character],['/server',2,3])
  assert.equal(searchNames(w,files,{...options,value:'/行号'})[0].settings,'codePrefs')
  assert.equal(searchNames(w,files,{...options,value:'/调度'})[0].settings,'schedule')
  for(const value of ['编辑器主题',...EDITOR_THEMES.map(theme=>theme.label)]){
    const [theme]=searchNames(w,files,{...options,value})
    assert.deepEqual([theme?.title,theme?.settings],['编辑器主题','codePrefs'],value)
  }
})
