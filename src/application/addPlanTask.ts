import {movePlanTask,planChildren} from '../domain/planTree.ts'
import {openTaskSession} from '../domain/sessionEditor.ts'
import {newTask,requestProjects,type Agent,type Request,type Task,type Workspace} from '../domain/workflow.ts'

export type TaskPlacement={target:Task,position:'after'|'inside'}

export function addPlanTask(w:Workspace,r:Request,name:string,agent:Agent,placement?:TaskPlacement){
  const previous=placement?.target??planChildren(r).at(-1)
  const task=newTask(r,name,requestProjects(r)[0]??'',previous?[previous.id]:[],[])
  if(placement)movePlanTask(r,task,placement.target,placement.position)
  if(task.talk.agent!==agent)delete task.talk.model
  task.talk.agent=agent
  openTaskSession(w,w.requests.indexOf(r),task)
  return task
}
