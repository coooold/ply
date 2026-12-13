import assert from 'node:assert/strict'
import {test} from 'node:test'
import {seed} from '../src/data/seed.ts'
import {ContentIndex} from '../src/domain/searchContent.ts'
import {searchNames,searchFiles} from '../src/domain/search.ts'
import {newTask,request,thread} from '../src/domain/workflow.ts'

const options={category:'全部',scope:'',value:'',limit:2}
const document={name:'client',root:'/client',path:'src/checkout.ts'}

test('跨需求检索同一关键词的历史消息和审查评论，结果记录各自精确位置',()=>{
  const w=seed()
  const r=request('已保存需求','api')
  const task=newTask(r,'同步',r.tasks[0].project,[],[])
  const node=r.flow.definition.nodes[0].id
  r.flow.sessions[node]=thread()
  r.flow.sessions[node].messages.push({from:'Codex',text:'节点回复\ncache.add()'})
  task.talk.messages.push({from:'我',text:'已经实现 cache.add()'})
  task.changeComments=[{id:'comment',version:1,path:'src/cache.ts',line:12,text:'调整 cache.add() 调用'}]
  w.requests=[r]
  w.chats=[{...thread(),title:'会话',messages:[{from:'我',text:'cache.add() 独立讨论'}]}]
  const hits=searchNames(w,[],{...options,category:'需求与会话',value:'cache.add()'})
  assert.equal(hits.length,4)
  assert.ok(hits.some(h=>h.id===task.id&&h.message===0))
  assert.ok(hits.some(h=>h.comment==='comment'))
  assert.ok(hits.some(h=>h.node===node&&h.message===0))
  assert.ok(hits.some(h=>h.chat===0&&h.message===0))
  assert.ok(hits.every(h=>h.ranges.some(([from,to])=>h.title.slice(from,to)==='cache.add()')))
  assert.deepEqual(searchNames(w,[],{...options,scope:'current',value:'cache.add()'}),[])
})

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

test('文本按行预览，字面量匹配保留原文列，支持全字、大小写、多种换行和当前文件过滤',()=>{
  const index=new ContentIndex()
  const q={...options,category:'文本',value:'a+b',limit:20}
  index.add({document,current:true,text:'  🐈 a+b a+b\rA+B\r\na+bc\n// aab\n  a+b'})
  index.add({document:{...document,path:'other.txt'},text:'a+b'})
  assert.deepEqual(index.find(q).hits.map(h=>[h.line,h.character]),[[1,5],[2,0],[3,0],[5,2],[1,0]])
  const filtered=index.find({...q,scope:'current',caseSensitive:true,wholeWord:true})
  assert.deepEqual(filtered.hits.map(h=>h.line),[1,5])
  assert.deepEqual(filtered.hits[0].ranges,[[3,6]])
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
