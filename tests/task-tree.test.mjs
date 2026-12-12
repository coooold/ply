import {test} from 'node:test'
import assert from 'node:assert/strict'
import {branchPath,taskDependencyTree,revealTaskInDependencyTree} from '../src/domain/taskDependencyTree.ts'
import {waiting} from '../src/domain/workflow.ts'

const graph=(...edges)=>edges.map((deps,i)=>({id:i+1,deps,rev:1,phase:'开发'}))
const summarize=steps=>steps.map(step=>step.kind==='task'?step.task.id:
  step.kind==='parallel'?step.branches.map(summarize):'cross')

test('长依赖链同级，显示顺序取决于依赖而非数组顺序',()=>{
  const tasks=Array.from({length:3000},(_,i)=>({id:i+1,deps:i?[i]:[]}))
  const expected=tasks.map(t=>t.id)
  assert.deepEqual(summarize(taskDependencyTree(tasks.reverse())),expected)
})

test('不等长并行分支与局部汇合保留各自顺序，打开任务只展开所在路径',()=>{
  const tasks=graph([],[1],[1],[2],[2],[4,5],[3,6],[7],[7])
  const tree=taskDependencyTree(tasks)
  assert.deepEqual(summarize(tree),[1,[[2,[[4],[5]],6],[3]],7,[[8],[9]]])
  const request={tasks,collapsedBranches:[...branchPath(tree,4),...branchPath(tree,9)]}
  revealTaskInDependencyTree(request,4)
  assert.deepEqual(request.collapsedBranches,branchPath(tree,9))
  const accept=t=>Object.assign(t,{phase:'已验收',review:1,test:1,accepted:1})
  accept(tasks[3])
  assert.deepEqual(waiting(request,tasks[5]).map(t=>t.id),[5])
  accept(tasks[4])
  assert.deepEqual(waiting(request,tasks[5]),[])
})

test('独立起点与连续并行组按真实依赖分隔，交叉依赖不伪造顺序',()=>{
  assert.deepEqual(summarize(taskDependencyTree(graph([],[1],[],[2,3]))),[[[1,2],[3]],4])
  assert.deepEqual(summarize(taskDependencyTree(graph([],[],[1,2],[1,2]))),[[[1],[2]],[[3],[4]]])
  const tasks=graph([],[],[1],[1,2])
  const [cross]=taskDependencyTree(tasks)
  assert.equal(cross.kind,'cross')
  assert.deepEqual(cross.tasks,tasks)
})
