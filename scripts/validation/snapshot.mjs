import {mkdirSync,readFileSync,writeFileSync} from 'node:fs'
import {dirname} from 'node:path'
import {sourceManifest} from './source.mjs'

export function captureSourceSnapshot(root) {
  return {version:1,files:sourceManifest(root)}
}

// The caller stores this outside the source manifest (for example under .cache/).
export function writeSourceSnapshot(root,file) {
  const snapshot=captureSourceSnapshot(root)
  mkdirSync(dirname(file),{recursive:true})
  writeFileSync(file,JSON.stringify(snapshot)+'\n')
  return snapshot
}

export function readSourceSnapshot(file) {
  const snapshot=JSON.parse(readFileSync(file,'utf8'))
  if (snapshot?.version!==1||!Array.isArray(snapshot.files)||snapshot.files.some(entry=>
    !Array.isArray(entry)||entry.length!==2||typeof entry[0]!=='string'||
    typeof entry[1]!=='string'||!/^[0-9a-f]{64}$/.test(entry[1]))) {
    throw Error('无效的验证基线快照：'+file)
  }
  return snapshot
}

export function changedFilesSinceSnapshot(root,snapshotOrFile) {
  const baseline=typeof snapshotOrFile==='string'?readSourceSnapshot(snapshotOrFile):snapshotOrFile
  const previous=new Map(baseline.files)
  const changed=[]
  for (const [file,digest] of sourceManifest(root)) {
    if (previous.get(file)!==digest) changed.push(file)
    previous.delete(file)
  }
  return changed.concat([...previous.keys()]).sort()
}
