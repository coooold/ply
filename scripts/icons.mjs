import {chromium} from 'playwright'
import {mkdir,writeFile} from 'node:fs/promises'

const dir='src-tauri/icons/'
await mkdir(dir,{recursive:true})
const browser=await chromium.launch()
const page=await browser.newPage()
const pngs=[]
for(const n of [16,32,64,128,256,512,1024]){
  const uri=await page.evaluate(n=>{
    const c=document.createElement('canvas')
    c.width=c.height=n
    const g=c.getContext('2d')
    g.scale(n/100,n/100)
    g.beginPath();g.roundRect(3,3,94,94,22);g.fillStyle='#202329';g.fill()
    g.lineJoin='round';g.lineCap='round';g.lineWidth=5.5
    g.strokeStyle='#92b8ff'
    g.stroke(new Path2D('M18 35L50 19L82 35L50 51Z'))
    g.strokeStyle='#e5efff'
    g.stroke(new Path2D('M18 50L50 66L82 50 M18 65L50 81L82 65'))
    return c.toDataURL()
  },n)
  const png=Buffer.from(uri.split(',')[1],'base64')
  if(png[25]!==6)throw Error('Expected RGBA')
  pngs.push(png)
  if([32,128].includes(n))await writeFile(dir+n+'x'+n+'.png',png)
}
await browser.close()
const entries=pngs.slice(0,5),ico=Buffer.alloc(6+entries.length*16)
ico.writeUInt16LE(1,2);ico.writeUInt16LE(entries.length,4)
let offset=ico.length
entries.forEach((png,i)=>{
  const j=6+i*16
  ico[j]=ico[j+1]=(16<<i)%256;ico.writeUInt16LE(1,j+4);ico.writeUInt16LE(32,j+6)
  ico.writeUInt32LE(png.length,j+8);ico.writeUInt32LE(offset,j+12);offset+=png.length
})
await writeFile(dir+'icon.ico',Buffer.concat([ico,...entries]))
function chunk(type,data){
  const header=Buffer.alloc(8);header.write(type);header.writeUInt32BE(8+data.length,4)
  return Buffer.concat([header,data])
}
const types=['icp4','icp5','icp6','ic07','ic08','ic09','ic10']
await writeFile(dir+'icon.icns',chunk('icns',Buffer.concat(pngs.map((data,i)=>chunk(types[i],data)))))
