import {build,context} from 'esbuild'
import {mkdir,copyFile,readFile,readdir,writeFile} from 'node:fs/promises'
const watch=process.argv.includes('--watch')
const config={
  entryPoints:{app:'src/main.tsx',searchWorker:'src/searchWorker.ts'},bundle:true,outdir:'dist',jsx:'automatic',
  define:{'process.env.NODE_ENV':JSON.stringify(watch?'development':'production')},
  legalComments:'inline',target:['safari16.4','chrome112'],minify:!watch
}
await mkdir('dist',{recursive:true})
await copyFile('index.html','dist/index.html')
await copyFile('node_modules/mermaid/dist/mermaid.min.js','dist/mermaid.min.js')
const lock=JSON.parse(await readFile('package-lock.json','utf8'))
const bundled=Object.entries(lock.packages).filter(([path,info])=>path&&!info.dev)
const notice=(await Promise.all(bundled.map(async ([path])=>{
  const file=(await readdir(path)).find(name=>/^license(?:\.md|\.txt)?$/i.test(name))
  const license=file?await readFile(path+'/'+file,'utf8'):
    (await readFile(path+'/README.md','utf8')).split(/^## License\s*$/im)[1]
  if(!license)throw Error('Missing license in '+path)
  return path.replace(/^node_modules\//,'')+'\n'+license
}))).join('\n\n')
const pstackLicense=await readFile('skills/pstack/LICENSE','utf8')
await writeFile('dist/THIRD_PARTY.txt',notice+'\n\npstack\n'+pstackLicense)
if(watch){
  const ctx=await context(config)
  await ctx.watch()
  await ctx.serve({servedir:'dist',host:'127.0.0.1',port:1420})
  console.log('http://127.0.0.1:1420')
}else{
  await build(config)
}
