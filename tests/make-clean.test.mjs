import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {chmodSync,copyFileSync,existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {delimiter,dirname,join} from 'node:path'
import {test} from 'node:test'

const skipMake=process.platform==='win32' ? '需要 POSIX Make 环境'
  : spawnSync('make',['--version'],{stdio:'ignore'}).error?.code==='ENOENT' && '未安装 make'

function fixture(t) {
  const root=mkdtempSync(join(tmpdir(),'ply-make-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  copyFileSync(new URL('../Makefile',import.meta.url),join(root,'Makefile'))
  const env={...process.env}
  for (const key of ['MAKEFLAGS','MFLAGS','MAKEFILES','GNUMAKEFLAGS','MAKEOVERRIDES']) delete env[key]
  const put=(path,contents,mode)=>{
    const file=join(root,path)
    mkdirSync(dirname(file),{recursive:true})
    writeFileSync(file,contents,{mode})
  }
  const make=(...args)=>{
    const result=spawnSync('make',args,{cwd:root,env,encoding:'utf8',timeout:10_000})
    assert.ifError(result.error)
    assert.equal(result.signal,null)
    return result
  }
  return {root,env,put,make}
}

function assertSuccess(result) {
  assert.equal(result.status,0,result.stdout+result.stderr)
}

test('make clean 只清理构建目录，不运行安装或构建，立即重跑仍成功',{skip:skipMake},t=>{
  const {root,env,put,make}=fixture(t)
  const generated=['dist','.cache/tauri-frontend','native/target','src-tauri/target','src-tauri/gen']
  for (const dir of generated) put(`${dir}/nested/.generated`,'待清理的构建产物')

  const preserved={
    'src/main.tsx':'未提交的前端修改',
    'native/src/lib.rs':'未提交的 Rust 修改',
    'src-tauri/tauri.conf.json':'本地桌面配置',
    'node_modules/dependency/index.js':'已安装的依赖',
    'release/Ply.app/Contents/Info.plist':'已打包的应用',
    'artifacts/run/report.json':'交付报告',
    '.ply/auto/run/reply.json':'自动交付状态',
    '.cache/runs/run/report.json':'验证记录',
    '.cache/isolated/run/workspace.sqlite':'隔离实例数据'
  }
  for (const [path,contents] of Object.entries(preserved)) put(path,contents)

  // 只拦截外部构建入口；make 和文件删除均真实执行。
  for (const tool of ['npm','cargo']) {
    put(`bin/${tool}`,`#!/bin/sh\nprintf '%s %s\\n' '${tool}' "$*" >> build-invocations\nexit 97\n`,0o755)
  }
  env.PATH=[join(root,'bin'),env.PATH].filter(Boolean).join(delimiter)
  assertSuccess(make('clean'))
  for (const dir of generated) assert.equal(existsSync(join(root,dir)),false,`${dir}/ 未被清理`)
  assertSuccess(make('clean'))
  for (const [path,contents] of Object.entries(preserved)) {
    assert.equal(readFileSync(join(root,path),'utf8'),contents,path)
  }
  assert.equal(existsSync(join(root,'build-invocations')),false,'清理调用了安装或构建命令')
})

test('实际删除失败时 make clean 返回非零并报告受影响的目录',{
  skip:skipMake || (process.getuid?.()===0 && 'root 不受此目录写权限限制')
},t=>{
  const {root,put,make}=fixture(t)
  put('dist/blocked.txt','受权限保护的构建产物')
  const dist=join(root,'dist')
  chmodSync(dist,0o555)
  let result
  try {
    result=make('clean')
    assert.notEqual(result.status,0,'真实删除失败不应被忽略')
    assert.match(result.stderr,/\bdist\b/,'应在错误输出中报告失败路径：'+result.stderr)
    assert.equal(readFileSync(join(dist,'blocked.txt'),'utf8'),'受权限保护的构建产物')
  } finally {
    if (existsSync(dist)) chmodSync(dist,0o755)
  }
  assertSuccess(make('clean'))
  assert.equal(existsSync(dist),false)
})

test('裸 make 默认选择 app，保留 release/Ply.app 输出路径',{skip:skipMake},t=>{
  const {make}=fixture(t)
  const implicit=make('-n')
  const explicit=make('-n','app')
  assertSuccess(implicit)
  assertSuccess(explicit)
  assert.equal(implicit.stdout,explicit.stdout)
  assert.match(explicit.stdout,/\brelease\/Ply\.app\b/)
})
