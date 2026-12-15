import {planDocument} from './planFiles.ts'
import type {Task} from './workflow.ts'

export type PstackStage='initial'|'product'|'technical'|'plan'|'develop'|'review'|'meeting'|'test'|'accept'|'archive'

export function nodeStage(id:string):PstackStage|undefined{
  switch(id){
    case 'product':case 'technical':case 'plan':case 'archive':return id
    case 'review':return 'meeting'
  }
}

export function taskStage(task:Task):PstackStage|undefined{
  switch(task.phase){
    case '设计':case '开发':
      if(task.kind!=='设计')return 'develop'
      if(task.files.some(f=>planDocument(f.path)==='product'))return 'product'
      if(task.files.some(f=>planDocument(f.path)==='technical'))return 'technical'
      return 'initial'
    case '审查':return 'review'
    case '测试':return 'test'
    case '验收':case '已验收':return 'accept'
  }
}
