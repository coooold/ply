import {spawnSync} from 'node:child_process'
import {copyFileSync, mkdirSync} from 'node:fs'
const action=process.argv[2]
if(!['dev','build'].includes(action))throw new Error('Expected dev or build')
const env={...process.env}
if(!env.CI){
  env.RUSTUP_DIST_SERVER ||= 'https://rsproxy.cn'
  env.RUSTUP_UPDATE_ROOT ||= 'https://rsproxy.cn/rustup'
}
const run=spawnSync(process.execPath,['node_modules/@tauri-apps/cli/tauri.js',action],{env,stdio:'inherit'})
if(run.error)throw run.error
if(run.status===0 && action==='build' && process.platform==='win32'){
  mkdirSync('artifacts',{recursive:true})
  copyFileSync('src-tauri/target/release/ply2.exe','artifacts/Ply2.exe')
  console.log('Windows 可执行文件已生成到 artifacts/Ply2.exe')
}
process.exitCode=run.status??1
