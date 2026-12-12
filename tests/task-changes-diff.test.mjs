import {test} from 'node:test'
import assert from 'node:assert/strict'
import {lineAnchor,taskDiff} from '../src/ui/taskChangesDiff.ts'

test('统一差异为新增和删除分别保留原始行号',()=>{
  const {rows,added,removed}=taskDiff('first\r\nsecond\r\nlast', 'first\nnew\nextra\nlast')
  assert.equal(added,2)
  assert.equal(removed,1)
  assert.deepEqual(rows.map(lineAnchor),[
    {side:'new',line:1,code:'first'},
    {side:'old',line:2,code:'second'},
    {side:'new',line:2,code:'new'},
    {side:'new',line:3,code:'extra'},
    {side:'new',line:4,code:'last'}
  ])
})

test('折叠未变化行后仍能定位新增和删除的准确位置',()=>{
  const unchanged=Array.from({length:14},(_,index)=>`row ${index+1}`).join('\n')
  const {rows}=taskDiff('before\n'+unchanged+'\nremoved\n', 'before\nextra\n'+unchanged+'\n')
  assert.deepEqual(rows.filter(row=>row.kind==='gap'),[{kind:'gap',count:8,old:5,new:6}])
  const last=rows.at(-1)
  assert.equal(last.kind,'remove')
  assert.deepEqual(lineAnchor(last),{side:'old',line:16,code:'removed'})
})
