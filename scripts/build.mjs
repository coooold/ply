import { build, context } from 'esbuild'
import { mkdir, copyFile, readFile, readdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

export async function buildFrontend({ outdir = 'dist', watch = false, port = 1420 } = {}) {
  const config = {
    entryPoints: { app: 'src/main.tsx', searchWorker: 'src/searchWorker.ts' },
    bundle: true, outdir, jsx: 'automatic',
    define: { 'process.env.NODE_ENV': JSON.stringify(watch ? 'development' : 'production') },
    legalComments: 'inline', target: ['safari16.4', 'chrome112'], minify: !watch
  }
  await mkdir(outdir, { recursive: true })
  await copyFile('index.html', join(outdir, 'index.html'))
  await copyFile('node_modules/mermaid/dist/mermaid.min.js', join(outdir, 'mermaid.min.js'))
  const lock = JSON.parse(await readFile('package-lock.json', 'utf8'))
  const bundled = Object.entries(lock.packages).filter(([path, info]) => path && !info.dev)
  const notice = (await Promise.all(bundled.map(async ([path]) => {
    const file = (await readdir(path)).find(name => /^license(?:\.md|\.txt)?$/i.test(name))
    const license = file ? await readFile(path + '/' + file, 'utf8') :
      (await readFile(path + '/README.md', 'utf8')).split(/^## License\s*$/im)[1]
    if (!license) throw Error('Missing license in ' + path)
    return path.replace(/^node_modules\//, '') + '\n' + license
  }))).join('\n\n')
  const pstackLicense = await readFile('skills/pstack/LICENSE', 'utf8')
  await writeFile(join(outdir, 'THIRD_PARTY.txt'), notice + '\n\npstack\n' + pstackLicense)
  if (!watch) {
    await build(config)
    return
  }

  const ctx = await context(config)
  try {
    await ctx.watch()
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
