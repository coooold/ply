import assert from 'node:assert/strict'
import {test} from 'node:test'
import {localTargets} from '../src/domain/localNavigation.ts'

const file='src/navigation.ts'
const query=(text,phrase,kind='definition')=>localTargets(text,file,text.indexOf(phrase)+phrase.length-1,kind)
const at=(line,character)=>({path:file,line,character})

test('lexical references exclude shadowed names, property keys, strings and comments',()=>{
  const text=[
    'const value = 1;',
    'const object = { value: 1 };',
    'function use(value: number) { return value }',
    'const returnValue = value;',
    'const string = "value"; // value'
  ].join('\n')
  assert.deepEqual(query(text,'return value'),[at(2,13)])
  assert.deepEqual(query(text,'const value','references'),[at(3,20)])
  assert.deepEqual(query(text,'// value'),[])
  assert.deepEqual(query(text,'{ value'),[])
})
