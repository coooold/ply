import {existsSync,readFileSync} from 'node:fs'
import {spawnSync} from 'node:child_process'
import {createRequire} from 'node:module'

const require = createRequire(import.meta.url)
const results = []
function check(name, probe, fix) {
  try {
    const detail = probe()
    if (!detail) throw Error('未找到')
    results.push({name,ok:true,detail})
  } catch (error) {
    results.push({name,ok:false,detail:error.message,fix})
  }
}
function command(name,...args) {
  const r = spawnSync(name,args,{encoding:'utf8',timeout:20000})
  if (r.error || r.status !== 0) throw r.error ?? Error(r.stderr.trim() || name+' 执行失败')
  return r.stdout.trim()
}
check('Node.js',()=>Number(process.versions.node.split('.')[0])>=24 && process.version,'安装 Node.js 24')
check('Git',()=>command('git','--version'),'安装 Git')
check('Git 基线',()=>command('git','rev-parse','--verify','HEAD'),'在带提交历史的 Ply2 工作树中执行')
check('npm 依赖',()=>{
  const {dependencies,devDependencies} = JSON.parse(readFileSync('package.json','utf8'))
  for (const [name,version] of Object.entries({...dependencies,...devDependencies})) {
    const actual = JSON.parse(readFileSync('node_modules/'+name+'/package.json','utf8')).version
    if (actual !== version) throw Error(name+' '+actual+' ≠ '+version)
  }
  return '与 package.json 一致'
},'npm ci')
check('Chromium',()=>{
  const file = require('playwright').chromium.executablePath()
  command(process.execPath,'--input-type=module','-e',
    "import {chromium} from 'playwright'; const browser=await chromium.launch(); await browser.close()")
  return existsSync(file) ? file : 'headless shell'
},'npx playwright install chromium')
for (const name of ['rustc','cargo']) check(name,()=>command(name,'--version'),'安装 Rust stable 和平台编译工具链')
if (process.platform === 'win32') {
  check('PowerShell',()=>command('pwsh','-NoProfile','-Command','$PSVersionTable.PSVersion.ToString()'),'安装 PowerShell 7')
  check('WebView2',()=>command('powershell.exe','-NoProfile','-Command',
    "Get-ItemProperty 'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\EdgeUpdate\\Clients\\*','HKCU:\\SOFTWARE\\Microsoft\\EdgeUpdate\\Clients\\*' -ErrorAction SilentlyContinue | Where-Object name -Match WebView2 | Select-Object -ExpandProperty pv; exit 0"),'安装 WebView2 Runtime')
  check('MSVC',()=>command(process.env['ProgramFiles(x86)']+'\\Microsoft Visual Studio\\Installer\\vswhere.exe','-latest','-products','*','-requires','Microsoft.VisualStudio.Component.VC.Tools.x86.x64','-property','installationPath'),'安装 Visual Studio C++ 桌面开发工具')
} else if (process.platform === 'darwin') {
  check('Xcode',()=>command('xcode-select','-p'),'xcode-select --install')
}
for (const r of results) console.log(r.ok?'PASS':'FAIL',r.name,r.detail,r.fix??'')
if (results.some(r=>!r.ok)) process.exitCode=1
