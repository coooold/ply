import {execFile} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {existsSync} from 'node:fs'
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises'
import {createRequire} from 'node:module'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {fileURLToPath, pathToFileURL} from 'node:url'
import {promisify} from 'node:util'

const run = promisify(execFile)
const options = {timeout: 30000, maxBuffer: 12 * 1024 * 1024, windowsHide: true}
const config = {
  securityLevel: 'strict',
  startOnLoad: false,
  htmlLabels: false,
  theme: 'base',
  themeVariables: {
    primaryColor:'#edf5fc', primaryBorderColor:'#6294bd', primaryTextColor:'#173953',
    secondaryColor:'#faf3e6', lineColor:'#536e86', edgeLabelBackground:'#ffffff',
  },
  flowchart: {htmlLabels: false, rankSpacing:30, nodeSpacing:32, padding:10, curve:'linear'},
  fontFamily: 'system-ui, sans-serif',
}
const jss = value => JSON.stringify(value).replaceAll('<', '\\u003c')

function mermaidBundle() {
  if (process.env.PLY_MERMAID_JS) return resolve(process.env.PLY_MERMAID_JS)
  const bundled = fileURLToPath(new URL('../assets/mermaid.min.js', import.meta.url))
  if (existsSync(bundled)) return bundled
  for (const from of [import.meta.url, join(process.cwd(), 'package.json')]) {
    try {
      return createRequire(from).resolve('mermaid/dist/mermaid.min.js')
    } catch (error) {
      if (error.code !== 'MODULE_NOT_FOUND') throw error
    }
  }
  throw Error('找不到 Mermaid。请在当前项目安装 mermaid，或设 PLY_MERMAID_JS 为 dist/mermaid.min.js 的绝对路径；也可配置 PLY_MMDC。')
}

async function renderInChrome(dir, source, id) {
  const bundle = mermaidBundle()
  if (!existsSync(bundle)) throw Error('PLY_MERMAID_JS 指定的 Mermaid 文件不存在：' + bundle)
  const page = join(dir, 'render.html')
  const bundleUrl = pathToFileURL(bundle).href.replaceAll('&', '&amp;')
  await writeFile(page, `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' file:; style-src 'unsafe-inline'; img-src data:; base-uri 'none'">
<pre id="result"></pre>
<script src="${bundleUrl}"></script>
<script>
(async () => {
  const result = document.querySelector('#result');
  try {
    if (!globalThis.mermaid) throw new Error('未加载 Mermaid 浏览器包');
    mermaid.initialize(${jss(config)});
    const {svg} = await mermaid.render(${jss(id)}, ${jss(source)});
    result.textContent = encodeURIComponent(JSON.stringify({svg}));
  } catch (error) {
    result.textContent = encodeURIComponent(JSON.stringify({error: error.message ?? String(error)}));
  }
})();
</script>`)
  const locations = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    ...[process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA]
      .filter(Boolean).map(root => join(root, 'Google', 'Chrome', 'Application', 'chrome.exe')),
  ]
  const browsers = process.env.PLY_CHROME
    ? [process.env.PLY_CHROME]
    : [...locations.filter(existsSync), 'google-chrome', 'chromium', 'chromium-browser']
  const args = [
    '--headless', '--dump-dom', '--disable-background-networking', '--no-first-run',
    '--virtual-time-budget=10000', `--user-data-dir=${join(dir, 'profile')}`, pathToFileURL(page).href,
  ]
  for (const browser of browsers) {
    let output
    try {
      output = await run(browser, args, options)
    } catch (error) {
      if (error.code === 'ENOENT' && !process.env.PLY_CHROME) continue
      throw Error('无法启动 Mermaid 渲染浏览器：' + browser, {cause: error})
    }
    const payload = output.stdout.match(/<pre id="result">([^<]*)<\/pre>/)?.[1]
    if (!payload) throw Error('Chrome 未返回 Mermaid 渲染结果。请检查 PLY_MERMAID_JS 和 PLY_CHROME。')
    const {svg, error} = JSON.parse(decodeURIComponent(payload))
    if (!svg) throw Error('Mermaid 渲染失败：' + error)
    return svg
  }
  throw Error('找不到 Chrome 或 Chromium。请设置 PLY_CHROME 为浏览器可执行文件，或配置 PLY_MMDC。')
}

async function renderSvg(dir, source, id) {
  const command = process.env.PLY_MMDC || 'mmdc'
  const input = join(dir, 'flow.mmd')
  const output = join(dir, 'flow.svg')
  const settings = join(dir, 'config.json')
  await Promise.all([writeFile(input, source), writeFile(settings, JSON.stringify(config))])
  try {
    await run(command, ['-i', input, '-o', output, '-c', settings, '-b', 'transparent'], options)
    return await readFile(output, 'utf8')
  } catch (cliError) {
    if (process.env.PLY_MMDC) {
      throw Error(`Mermaid CLI 渲染失败（${command}）：${cliError.stderr?.trim() || cliError.message}`, {cause: cliError})
    }
    return renderInChrome(dir, source, id)
  }
}

export async function flow(mermaidSource, anchors) {
  const source = typeof mermaidSource === 'string' ? mermaidSource.trim() : ''
  const definition = source.replace(/^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/, '')
    .replace(/^(?:\s*%%[^\r\n]*(?:\r?\n|$))+/, '').trimStart()
  if (!/^(?:graph|flowchart)\b/.test(definition)) {
    throw Error('请填写以 graph 或 flowchart 开头的 Mermaid 核心逻辑流程图')
  }

  const dir = await mkdtemp(join(tmpdir(), 'ply-mermaid-'))
  let svg
  try {
    svg = (await renderSvg(dir, source, 'ply-flow-' + randomUUID())).trim()
      .replace(/^<\?xml[^>]*>\s*/, '')
  } finally {
    await rm(dir, {recursive: true, force: true})
  }
  if (!/^<svg\b[\s\S]*<\/svg>$/.test(svg)) throw Error('Mermaid 渲染未生成 SVG')
  // The graph is embedded in the report, so node links must stay in this document.
  svg = svg.replace(/<a\b[^>]*>/gi, tag => {
    const link = tag.match(/\s(?:xlink:)?href=(["'])(.*?)\1/i)?.[2]
    if (link === undefined) return tag
    if (!/^#[a-zA-Z][\w-]*$/.test(link) || (anchors && !anchors.has(link.slice(1)))) {
      throw Error('流程图引用了不存在的走读位置：' + link)
    }
    return tag.replace('xlink:href=', 'href=').replace(/\s+target=(["'])[^"']*\1/i, '')
  })
  return `<style>.ply-flow{margin:16px auto;max-width:850px}.ply-flow>svg{display:block;height:auto;margin-inline:auto}</style><figure class="ply-flow" aria-label="核心逻辑流程图">${svg}</figure>`
}
