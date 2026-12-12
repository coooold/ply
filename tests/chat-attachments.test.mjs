import assert from 'node:assert/strict'
import test from 'node:test'
import {attachmentError,attachmentLabel,maxTextBytes,prepareContext} from '../src/domain/chatAttachments.ts'

const file={kind:'file',id:'a',name:'view.ts',project:'应用',path:'src/view.ts',text:'const one = "一"\n'}
const selected={...file,kind:'selection',id:'b',lines:[3,4],text:'export const title = "示例"\n'}
const image={kind:'image',id:'c',name:'截图.png',mediaType:'image/png',size:1024}

test('includes the exact text snapshots and returns separate image references',()=>{
  const result=prepareContext('检查文案',[file,image,selected])
  assert.match(result.prompt,/^检查文案/)
  const contents=JSON.parse(result.prompt.slice(result.prompt.lastIndexOf('\n')+1))
  assert.deepEqual(contents,[
    {type:'文件',file:'应用 / src/view.ts',content:file.text},
    {type:'图片',name:'截图.png'},
    {type:'代码选区',file:'应用 / src/view.ts · 3–4 行',content:selected.text}
  ])
  assert.deepEqual(result.images,[image])
  assert.equal(attachmentLabel(selected),contents[2].file)
  assert.match(prepareContext('',[image]).prompt,/请查看附加的上下文/)
  assert.deepEqual(prepareContext('保留正文'),{prompt:'保留正文',images:[]})
})

test('checks aggregate context sizes in bytes',()=>{
  assert.equal(attachmentError([file,selected,image]),undefined)
  assert.match(attachmentError([{...file,text:'字'.repeat(maxTextBytes/3)}]),/24 KiB/)
  assert.match(attachmentError([{...image,size:5*1024*1024}]),/4 MiB/)
  assert.match(attachmentError(Array(3).fill({...image,size:3*1024*1024})),/6 MiB/)
})
