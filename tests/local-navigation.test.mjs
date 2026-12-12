import assert from 'node:assert/strict'
import {test} from 'node:test'
import {identifierAt,localTargets} from '../src/domain/localNavigation.ts'

const file='src/navigation.ts'
const query=(text,phrase,kind='definition')=>localTargets(text,file,text.indexOf(phrase)+phrase.length-1,kind)
const at=(line,character)=>({path:file,line,character})

test('identifiers use UTF-16 coordinates and include private names',()=>{
  const text='🧩 𝒜bc + #字段'
  assert.deepEqual(identifierAt(text,4),{from:3,to:7,name:'𝒜bc'})
  assert.deepEqual(identifierAt(text,10),{from:10,to:13,name:'#字段'})
  assert.equal(identifierAt('123',1),undefined)
})

test('local TypeScript navigation follows declared contracts, abstract classes and methods',()=>{
  const text=[
    'interface Contract { run(): Output }',
    'abstract class Base implements Contract { abstract run(): Output }',
    'class Runner extends Base { run(): Output { return new Output() } }',
    'class Other implements Contract { run(): Output { return new Output() } }',
    'class Unrelated { run(): Output {} }',
    'class Output {}',
    'const base: Contract = new Runner();',
    'const concrete = new Runner();',
    'base.run();',
    'concrete.run();',
    'unknown.run();',
    'let output = concrete.run();'
  ].join('\n')
  assert.deepEqual(query(text,'base.run'),[at(0,21)])
  assert.deepEqual(query(text,'concrete.run'),[at(2,28)])
  assert.deepEqual(query(text,'concrete.run','declaration'),[at(0,21),at(1,51)])
  assert.deepEqual(query(text,'base.run','implementation'),[at(2,28),at(3,34)])
  assert.deepEqual(query(text,'abstract run','implementation'),[at(2,28)])
  assert.deepEqual(query(text,'interface Contract','implementation'),[at(2,6),at(3,6)])
  assert.deepEqual(query(text,'let output','typeDefinition'),[at(5,6)])
  assert.deepEqual(query(text,'unknown.run'),[])
})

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

test('Go definition fallback accepts call sites and rejects comments',()=>{
  const text='package main\nfunc calculate() {}\nfunc main() { calculate() }\n// calculate'
  const resolve=phrase=>localTargets(text,'main.go',text.indexOf(phrase)+phrase.length-1,'definition')
  assert.deepEqual(resolve('{ calculate'),[{path:'main.go',line:1,character:5}])
  assert.deepEqual(resolve('// calculate'),[])
})
