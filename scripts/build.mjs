import { build, context } from 'esbuild'
import { createHash } from 'node:crypto'
import { mkdir, copyFile, readFile, readdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

export async function buildFrontend({ outdir = 'dist', watch = false, port = 1420, instanceToken = '', root = process.cwd() } = {}) {
  const config = {
    entryPoints: { app: 'src/main.tsx', searchWorker: 'src/searchWorker.ts' },
    absWorkingDir: root, bundle: true, outdir: resolve(root, outdir), jsx: 'automatic',
    define: { 'process.env.NODE_ENV': JSON.stringify(watch ? 'development' : 'production') },
    legalComments: 'inline', target: ['safari16.4', 'chrome112'], minify: !watch
  }
  outdir = config.outdir
  await mkdir(outdir, { recursive: true })
  if (!watch) await copyFile(join(root, 'index.html'), join(outdir, 'index.html'))
  await copyFile(join(root, 'node_modules/mermaid/dist/mermaid.min.js'), join(outdir, 'mermaid.min.js'))
  const lock = JSON.parse(await readFile(join(root, 'package-lock.json'), 'utf8'))
  const bundled = Object.entries(lock.packages).filter(([path, info]) => path && !info.dev)
  const notice = (await Promise.all(bundled.map(async ([path]) => {
    const file = (await readdir(join(root, path))).find(name => /^license(?:\.md|\.txt)?$/i.test(name))
    const license = file ? await readFile(join(root, path, file), 'utf8') :
      (await readFile(join(root, path, 'README.md'), 'utf8')).split(/^## License\s*$/im)[1]
    if (!license) throw Error('Missing license in ' + path)
    return path.replace(/^node_modules\//, '') + '\n' + license
  }))).join('\n\n')
  const pstackLicense = await readFile(join(root, 'skills/pstack/LICENSE'), 'utf8')
  await writeFile(join(outdir, 'THIRD_PARTY.txt'), notice + '\n\npstack\n' + pstackLicense)
  if (!watch) {
    await build(config)
    return
  }

  // A same-origin script works with the desktop CSP. Tracking index.html as an
  // input also puts HTML-only changes on esbuild's normal /esbuild event stream.
  const htmlPath = join(root, 'index.html')
  config.entryPoints['dev-reload'] = 'ply-dev-reload'
  config.plugins = [{
    name: 'ply-dev-reload',
    setup(plugin) {
      plugin.onResolve({ filter: /^ply-dev-reload$/ }, () => ({ path: 'runtime', namespace: 'ply-dev-reload' }))
      plugin.onLoad({ filter: /.*/, namespace: 'ply-dev-reload' }, async () => {
        const html = await readFile(htmlPath, 'utf8')
        const revision = createHash('sha256').update(html).digest('hex')
        await writeFile(join(outdir, 'index.html'), html.replace(/<\/body>/iu, '<script src="./dev-reload.js"></script>\n</body>'))
        return {
          contents: `/*! ply-dev:${instanceToken}:${revision} */\nnew EventSource('/esbuild').addEventListener('change', () => location.reload())`,
          watchFiles: [htmlPath]
        }
      })
    }
  }]
  const ctx = await context(config)
  try {
    await ctx.watch()
    await ctx.rebuild()
    const server = await ctx.serve({ servedir: outdir, host: '127.0.0.1', port })
    return { url: `http://127.0.0.1:${server.port}`, dispose: () => ctx.dispose() }
  } catch (error) {
    await ctx.dispose()
    throw error
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values } = parseArgs({ options: { watch: { type: 'boolean' }, outdir: { type: 'string' } } })
  const server = await buildFrontend(values)
  if (server) console.log(server.url)
}
