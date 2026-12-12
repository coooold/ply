import assert from 'node:assert/strict'
import {test} from 'node:test'
import {extractSymbols} from '../src/domain/structure.ts'

const shapes=symbols=>symbols.map(({name,kind,container})=>[name,kind,container??''])

test('TypeScript classifies declarations and preserves nested names and UTF-16 positions',()=>{
  const text=[
    '/* function commentOnly() {} */ export namespace App.Api {',
    '  class Client { #token = ""; /* 🧩 */ fetch() { return call("class InString {}"); } }',
    '  interface Source { fetch(): void; address: string; }',
    '  type Request = {payload: string};',
    '  enum State { Pending, Done = 1 }',
    '  export const create = () => new Client();',
    '  export const Registry = class { load() {} };',
    '  export const nested = { level: { value: 1 }, run() {} };',
    '}',
    'export const {original: renamed, ...others} = box;'
  ].join('\r\n')
  const symbols=extractSymbols('src/CLIENT.TS',text)
  assert.deepEqual(shapes(symbols),[
    ['App','命名空间',''],['Api','命名空间','App'],
    ['Client','类','App.Api'],['#token','字段','App.Api.Client'],['fetch','方法','App.Api.Client'],
    ['Source','接口','App.Api'],['fetch','方法','App.Api.Source'],['address','字段','App.Api.Source'],
    ['Request','类型','App.Api'],['payload','字段','App.Api.Request'],
    ['State','枚举','App.Api'],['Pending','枚举成员','App.Api.State'],['Done','枚举成员','App.Api.State'],
    ['create','函数','App.Api'],['Registry','类','App.Api'],['load','方法','App.Api.Registry'],
    ['nested','对象','App.Api'],['level','对象','App.Api.nested'],['value','字段','App.Api.nested.level'],
    ['run','方法','App.Api.nested'],['renamed','常量',''],['others','常量','']
  ])
  assert.deepEqual(symbols[4],{
    name:'fetch',kind:'方法',container:'App.Api.Client',line:2,character:text.split('\r\n')[1].indexOf('fetch')
  })
  assert.deepEqual(shapes(extractSymbols('src/app.tsx','export const App = () => <main>function Visible() {}</main>;')),
    [['App','函数','']])
})

test('Python finds decorated and nested definitions without indexing references or repeated assignments',()=>{
  const source=[
    '"""',
    'def ignored(): pass',
    '"""',
    'class Container:',
    '    a, b = load()',
    '    b = load()',
    '    @decorator',
    '    async def method(self):',
    '        self.field: int = 1',
    '        self.field = 2',
    '        self.field.run()',
    '        def nested(): pass',
    'def top(): pass'
  ].join('\n')
  assert.deepEqual(shapes(extractSymbols('types.pyi',source)),[
    ['Container','类',''],['a','字段','Container'],['b','字段','Container'],['method','方法','Container'],
    ['field','字段','Container'],['nested','函数','Container.method'],['top','函数','']
  ])
})

test('Go receivers and Rust implementations qualify members with the declared type',()=>{
  const go=[
    'package jobs',
    'type Box[T any] struct { a, b T; *Embedded }',
    'type Work interface { Run() error }',
    'func (box *Box[T]) Run() error { return compute(box.a) }',
    'func Start() { local := Box[int]{}; local.Run() }'
  ].join('\n')
  assert.deepEqual(shapes(extractSymbols('jobs.go',go)),[
    ['jobs','包',''],['Box','结构体','jobs'],['a','字段','jobs.Box'],['b','字段','jobs.Box'],
    ['Embedded','字段','jobs.Box'],['Work','接口','jobs'],['Run','方法','jobs.Work'],
    ['Run','方法','jobs.Box'],['Start','函数','jobs']
  ])

  const rust=[
    'mod jobs {',
    '  struct Box<T> { item: T }',
    '  trait Work { type Output; fn run(&self); }',
    '  impl<T> Work for Box<T> { type Output = T; fn run(&self) { calculate(); } }',
    '  mod nested { impl<T> super::Box<T> { const READY: bool = true; } }',
    '}'
  ].join('\n')
  assert.deepEqual(shapes(extractSymbols('jobs.rs',rust)),[
    ['jobs','模块',''],['Box','结构体','jobs'],['item','字段','jobs.Box'],
    ['Work','特征','jobs'],['Output','类型','jobs.Work'],['run','方法','jobs.Work'],
    ['Output','类型','jobs.Box'],['run','方法','jobs.Box'],
    ['nested','模块','jobs'],['READY','常量','jobs.Box']
  ])
})

test('PHP namespaces qualify class, interface and enum members',()=>{
  const text=[
    '<?php',
    'namespace Example\\Project;',
    'interface Action { public function run(): void; }',
    'class Task implements Action { private string $value; public function run(): void { execute(); } }',
    'enum State { case Pending; }'
  ].join('\n')
  assert.deepEqual(shapes(extractSymbols('tasks.php',text)),[
    ['Example.Project','命名空间',''],
    ['Action','接口','Example.Project'],['run','方法','Example.Project.Action'],
    ['Task','类','Example.Project'],['$value','字段','Example.Project.Task'],['run','方法','Example.Project.Task'],
    ['State','枚举','Example.Project'],['Pending','枚举成员','Example.Project.State']
  ])
})

test('Java fallback indexes declarations across lines and ignores calls and masked text',()=>{
  const text=[
    'package org.example;',
    '/* class Ignored {} */',
    'public class Widget {',
    ' private final String label = label();',
    ' public Widget(String label) { init(label); }',
    ' @Override',
    ' public String run(String run) { return "class Fake {}"; }',
    ' private <T extends Number>',
    ' List<T> process(T item) throws IOException { return call(item); }',
    ' interface Contract { void execute(); }',
    '}'
  ].join('\n')
  const symbols=extractSymbols('Widget.java',text)
  assert.deepEqual(shapes(symbols),[
    ['Widget','类','org.example'],['label','字段','org.example.Widget'],
    ['Widget','构造方法','org.example.Widget'],['run','方法','org.example.Widget'],
    ['process','方法','org.example.Widget'],['Contract','接口','org.example.Widget'],
    ['execute','方法','org.example.Widget.Contract']
  ])
  assert.equal(symbols[3].character,text.split('\n')[6].indexOf('run'))
})

test('Protobuf fallback distinguishes fields, enum variants and RPCs',()=>{
  const text=[
    'package job.v1;',
    'message Job {',
    '  string name = 1;',
    '  enum Phase { NEW = 0; }',
    '  oneof target { string id = 2; }',
    '}',
    'service Scheduler { rpc Run (Job) returns (Job); }',
  ].join('\n')
  assert.deepEqual(shapes(extractSymbols('job.proto',text)),[
    ['Job','消息','job.v1'],['name','字段','job.v1.Job'],['Phase','枚举','job.v1.Job'],
    ['NEW','枚举成员','job.v1.Job.Phase'],['target','字段组','job.v1.Job'],['id','字段','job.v1.Job.target'],
    ['Scheduler','服务','job.v1'],['Run','远程过程','job.v1.Scheduler']
  ])
  assert.deepEqual(extractSymbols('README.md','class Example {}'),[])
})
