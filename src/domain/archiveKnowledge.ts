import {requestScope} from './directories.ts'
import {requestHandoffPath} from './planFiles.ts'
import type {Request} from './workflow.ts'
import {LocalizedError} from '../i18n/messages.ts'

const directory='docs/ply/knowledge'
export const knowledgeHint='按当前模块和场景检索关联项目的 '+directory+'/（如存在），查阅相关条目，核对现行代码与测试，以最新有效证据为准。'
export const archiveHint='对照方案、最终差异、评审返修、测试与验收记录，提炼下次会改变做法的非平凡知识：反直觉取舍、隐性约束、易错根因和验证方法。按所属项目在 advance_node.knowledge 中提交新增内容，由 Ply 落盘。每个数组元素对应一条知识，用场景作 Markdown 二级标题，说明触发条件、问题、选择及放弃替代方案的理由、后果与适用边界，引用可核实的代码、测试或提交及结果。先检索已有记录，变更时注明替代关系；不重复已有事实，不记流水账、原始对话或凭据。没有可验证的新知识就省略该参数。'

export function knowledgeProjects(r:Request){
  return requestHandoffPath(r)?requestScope(r).filter(p=>p.root):[]
}

export function archiveNotes(r:Request,value:unknown){
  if(value===undefined)return []
  if(!Array.isArray(value))throw new LocalizedError('chat.flow.invalidCalls')
  const projects=knowledgeProjects(r)
  const notes=new Map<string,string[]>()
  for(const entry of value){
    const root=projects.find(p=>p.name===entry?.project)?.root
    if(!root||typeof entry.markdown!=='string'||!entry.markdown.trim())throw new LocalizedError('chat.flow.invalidCalls')
    const sections=notes.get(root)??[]
    const section=entry.markdown.trim()
    if(!sections.includes(section))sections.push(section)
    notes.set(root,sections)
  }
  return [...notes].map(([root,sections])=>({root,path:directory+'/'+r.id+'.md',sections}))
}
