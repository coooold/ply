import type {createI18n} from '../i18n/messages.ts'
import type {AutoTestResult} from '../platform/autoTests.ts'

type Translate=ReturnType<typeof createI18n>['t']
export type TestReportReceipt={
  report:AutoTestResult
  version:number
  state:'passed'|'failed'|'accepted'|'addTests'|'recordTests'
}

export function testReportOutput({diagnostics,output}:Pick<AutoTestResult,'diagnostics'|'output'>,tr:Translate,limit?:number){
  const details=diagnostics?.map(diagnostic=>{
    if(diagnostic.kind==='noProjects')return tr('chat.quality.diagnostic.noProjects')
    const message=diagnostic.kind==='runner'
      ? tr(`chat.quality.diagnostic.${diagnostic.error.kind}`,{
          ...('program' in diagnostic.error?{program:diagnostic.error.program}:{}),
          ...('detail' in diagnostic.error?{detail:diagnostic.error.detail}:{})
        })
      : tr(`chat.quality.diagnostic.${diagnostic.kind}`,'detail' in diagnostic?{detail:diagnostic.detail}:{})
    return diagnostic.heading+'\n'+message
  })??[]
  const command=limit===undefined?output:output.slice(-limit)
  if(command)details.push(command)
  return details.join('\n\n')
}

export function testReceiptText({report,version,state}:TestReportReceipt,tr:Translate){
  if(state==='addTests'||state==='recordTests')
    return [testReportOutput(report,tr),tr(`chat.quality.${state}`)].filter(Boolean).join('\n')
  const runner=report.runner||tr('chat.localProjectTest')
  return [tr(`chat.quality.tests.${state}`,{runner,version:String(version)}),testReportOutput(report,tr,4000)]
    .filter(Boolean).join('\n')
}
