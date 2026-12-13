import assert from 'node:assert/strict'
import {test} from 'node:test'
import {seed} from '../src/data/seed.ts'
import {ContentIndex} from '../src/domain/searchContent.ts'
import {searchNames,searchFiles} from '../src/domain/search.ts'

const options={category:'全部',scope:'',value:'',limit:2}
const document={name:'client',root:'/client',path:'src/checkout.ts'}

test('搜索结果按相关度分页，后到的定义能超过已返回的文本，切换条件不重复计数',()=>{
  const index=new ContentIndex()
  const q={...options,value:'run'}
  index.add({document,text:'// run\r\n// run\r\n// run'})
  assert.equal(index.find(q).total,3)
  index.add({document:{...document,path:'model.ts'},text:'class Service { run() {} }'})
  const {hits,total}=index.find({...q})
  assert.equal(total,5)
  assert.equal(hits.length,2)
  assert.equal(hits[0].title,'Service.run')
  assert.deepEqual(hits[0].ranges,[[8,11]])
  assert.equal(index.find({...q,limit:10}).hits.length,5)
  assert.equal(index.find({...q,category:'符号'}).total,1)
  assert.equal(index.find({...q,category:'类与类型'}).total,0)
  assert.equal(index.find({...q,category:'符号',value:'Service#run'}).hits[0].character,16)
})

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
})
