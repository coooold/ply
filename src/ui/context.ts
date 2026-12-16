import type {TaskPlacement} from '../application/addPlanTask.ts'
import {createContext,useContext} from 'react'
import type {Workspace,Task,Request,Thread,SoloChat,DocumentPath,EditorTarget} from '../domain/workflow.ts'
import {schedule} from '../domain/workflow.ts'
import type {sessionEditor} from '../domain/sessionEditor.ts'
import type {Project,Pick} from '../platform/projects'
import type {AgentAvailability} from '../platform/persistence'
import type {ChatRun} from './ChatRun'

export type Action={kind:'newTask',request:Request,placement?:TaskPlacement}
export type LiveJob={channel:Thread,agent:Thread['agent'],testing?:boolean,run:ChatRun,roots:string[]}
export type Modal='search'|'newRequest'|'settings'|'schedule'|'codePrefs'|'chatPrefs'|'skillPrefs'|'mcpPrefs'|'lspPrefs'|'queue'|Action
export type HistoryJump={channel:Thread,message:number}|{task:Task,comment:string}
export type TaskChangesMode='changes'|'review'
export type Controller=ReturnType<typeof sessionEditor>&{
  initialBrief:string,
  forgetProjects:(roots:string[])=>void,
  newChat:()=>void,
  showNode:(request:Request,id:string)=>void,
  clearChat:(channel:Thread)=>Promise<void>,
  openNode:(request:Request,id:string)=>void,
  setRequestPaused:(request:Request,paused:boolean)=>Promise<boolean>,
  send:(channel:Thread,automatic?:string,retryIndex?:number,execute?:boolean)=>Promise<boolean>,
  sendUserText:(channel:Thread,text:string)=>Promise<boolean>,
  enqueuePlan:(request:Request)=>void,
  showChanges:(task?:Task,mode?:TaskChangesMode)=>void,
  historyJump?:HistoryJump, setHistoryJump:(target?:HistoryJump)=>void,
  projects:Project[],loadProject:(root:string,force?:boolean)=>Promise<void>,
  connect:(bindChat?:SoloChat|Request)=>void,refresh:(root:string)=>void,
  preview:Pick|null,jump?:{line:number,character:number,tab:DocumentPath},
  openDocument:(doc:EditorTarget,line?:number,character?:number)=>void,
  running:LiveJob[], setRunning:(fn:(jobs:LiveJob[])=>LiveJob[])=>void,
  available?:AgentAvailability,
  locked:boolean, exclusive:(fn:()=>Promise<void>)=>Promise<void>,
  workspaceName:string, w:Workspace, r:Request, t:Task, jobs:ReturnType<typeof schedule>,
  edit:(fn:()=>void)=>boolean, modal:(m:Modal|null,brief?:string)=>void, notify:(s:string)=>void
}
export const Context=createContext<Controller|null>(null)
export function useApp(){return useContext(Context)!}
