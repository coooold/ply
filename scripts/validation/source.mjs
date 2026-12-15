import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {readFileSync,existsSync,readdirSync,statSync,copyFileSync,mkdirSync} from 'node:fs'
import {join,basename,relative,sep} from 'node:path'

const hash = bytes=>createHash('sha256').update(bytes).digest('hex')
const git = (cwd,...args)=>execFileSync('git',args,{cwd,encoding:'utf8',maxBuffer:16*1024*1024})

// A Windows drive prefix is parsed by Tauri as a URL scheme and opens a
// directory listing in WebView2. Both smoke and release must embed the files.
export function tauriFrontend(dist) {
  return relative('src-tauri',dist).split(sep).join('/')
}

export function sourceManifest(cwd=process.cwd()) {
  const files=git(cwd,'ls-files','-z','--cached','--others','--exclude-standard')
    .split('\0').filter(Boolean)
  return [...new Set(files)].sort().flatMap(file=>{
    const path=join(cwd,file)
    return existsSync(path)&&statSync(path).isFile()?[[file,hash(readFileSync(path))]]:[]
  })
}

export function sourceSnapshot(cwd=process.cwd()) {
  const commit=git(cwd,'rev-parse','HEAD').trim()
  return {commit,sha256:hash(JSON.stringify(sourceManifest(cwd))),changes:git(cwd,'status','--porcelain=v1','-uall').trimEnd().split('\n').filter(Boolean)}
}

export function frontendSnapshot(dist) {
  const entries=readdirSync(dist).sort().map(file=>[file,hash(readFileSync(join(dist,file)))])
  for (const file of ['index.html','app.js','app.css','searchWorker.js','mermaid.min.js','THIRD_PARTY.txt']) {
    if (!entries.some(([name])=>name===file)) throw Error('前端构建缺少 '+file)
  }
  return hash(JSON.stringify(entries))
}

export function bundleSnapshot(path) {
  const bytes=readFileSync(path)
  return {file:basename(path),bytes:bytes.length,sha256:hash(bytes)}
}

export function collectBundles(output,target,platform=process.platform) {
  const dmg=join(target,'release/bundle/dmg')
  const files=platform==='win32'?[join(target,'release/ply.exe')]:
    platform==='darwin'?readdirSync(dmg).filter(f=>f.endsWith('.dmg')).map(f=>join(dmg,f)):[]
  if (!files.length || files.some(file=>!statSync(file).size)) throw Error('没有本次构建的桌面包，请检查平台、构建日志和输出目录')
  mkdirSync(output,{recursive:true})
  return files.map(file=>{
    const path=join(output,platform==='win32'?'Ply.exe':basename(file))
    copyFileSync(file,path)
    return bundleSnapshot(path)
  })
}
