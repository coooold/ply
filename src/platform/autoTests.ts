import {invoke} from './persistence.ts'

export type AutoTestResult={runner:string,passed:boolean,output:string,unavailable?:boolean}

export async function autoTests(roots:string[]):Promise<AutoTestResult>{
  return invoke<AutoTestResult>('run_auto_tests',{roots})
}
