import {invoke} from './persistence.ts'

type RunnerError=
  {kind:'start',program:string,detail:string}|{kind:'wait',detail:string}|{kind:'timeout'|'outputTimeout'}
type TestDiagnostic=
  {kind:'noProjects'}|
  {kind:'missingSuite'|'missingCargoManifest'|'noPassingCases'|'outputClipped',heading:string}|
  {kind:'packageRead'|'packageParse',heading:string,detail:string}|
  {kind:'runner',heading:string,error:RunnerError}
export type TestReport={passed:boolean,output:string,diagnostics?:TestDiagnostic[]}
export type AutoTestResult=TestReport&{runner:string,unavailable?:boolean}

export async function autoTests(roots:string[],goTests?:string[][]):Promise<AutoTestResult>{
  return invoke<AutoTestResult>('run_auto_tests',{roots,goTests})
}
