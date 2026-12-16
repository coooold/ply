// UUIDv8 的最后 11 位存放本地日期和随机短码。原生层据此核对分支归属。
export function createFeatureBranch(date=new Date(),uuid:string=crypto.randomUUID()){
  const two=(value:number)=>String(value).padStart(2,'0')
  const day=two(date.getFullYear()%100)+two(date.getMonth()+1)+two(date.getDate())
  const random=uuid.slice(-5)
  const id=uuid.slice(0,14)+'8'+uuid.slice(15,25)+day+random
  return {id,branch:`ply-feature/${day}-${random}`}
}
