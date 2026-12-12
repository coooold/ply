import {scenarios} from './index.mjs'
import {runScenario} from '../diagnostics/evidence.mjs'
const name=process.argv[2]
if (!Object.hasOwn(scenarios,name)) throw Error('未知场景 '+name)
await runScenario(name,scenarios[name],{dir:process.env.PLY2_EVIDENCE,hold:process.argv.includes('--hold')})
