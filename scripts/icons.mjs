import {execFileSync} from 'node:child_process'
import {copyFile,mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

const logo=`<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 100 100">
  <rect x="3" y="3" width="94" height="94" rx="22" fill="#202329"/>
  <g fill="none" stroke-linejoin="round" stroke-linecap="round" stroke-width="5.5">
    <path stroke="#92b8ff" d="M18 35L50 19L82 35L50 51Z"/>
    <path stroke="#e5efff" d="M18 50L50 66L82 50 M18 65L50 81L82 65"/>
  </g>
</svg>`

const temp=await mkdtemp(join(tmpdir(),'ply2-icons-'))
try {
  const source=join(temp,'icon.svg')
  await writeFile(source,logo)
  execFileSync(process.execPath,['node_modules/@tauri-apps/cli/tauri.js','icon',source,'-o',temp])
  const dir='src-tauri/icons'
  await mkdir(dir,{recursive:true})
  for (const name of ['32x32.png','128x128.png','icon.ico','icon.icns']) {
    await copyFile(join(temp,name),join(dir,name))
  }
} finally {
  await rm(temp,{recursive:true,force:true})
}
