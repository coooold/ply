#!/usr/bin/env node
import {readFileSync, renameSync, writeFileSync} from 'node:fs'
import {flow} from './flow.mjs'
import {collect, report} from './report.mjs'

const [input, output] = process.argv.slice(2)
if (!output || process.argv.length !== 4) throw Error('用法：node walkthrough.mjs 评审.json review.html')
const config = JSON.parse(readFileSync(input, 'utf8'))
const scope = collect(config.projects)
const svg = await flow(config.mermaid, scope.anchors)
const html = report(config, scope, svg)
const temp = output + '.' + process.pid + '.tmp'
writeFileSync(temp, html)
renameSync(temp, output)
console.log('已生成 ' + scope.files.length + ' 个文件的代码评审：' + output)
