import {spawnSync} from 'node:child_process'
import {copyFileSync, mkdirSync} from 'node:fs'
const [action,...args]=process.argv.slice(2)
if(!['dev','build'].includes(action))throw new Error('Expected dev or build')
if(action==='dev')args.unshift('--config','src-tauri/tauri.test.json')
const env={...process.env}
if(!env.CI){
  env.RUSTUP_DIST_SERVER ||= 'https://rsproxy.cn'
  env.RUSTUP_UPDATE_ROOT ||= 'https://rsproxy.cn/rustup'
}
const run=spawnSync(process.execPath,['node_modules/@tauri-apps/cli/tauri.js',action,...args],{env,stdio:'inherit'})
if(run.error)throw run.error
if(run.status===0 && action==='build' && process.platform==='win32'){
  const output='release/Ply.exe'
  mkdirSync('release',{recursive:true})
  copyFileSync('src-tauri/target/release/ply.exe',output)
  console.log('Windows 可执行文件已生成到 '+output)
}
process.exitCode=run.status??1
