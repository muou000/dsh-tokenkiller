import { compactGitDiff, filterCommandOutput } from '../command-filters.js'
import { PRESSURE_CASES } from './cases.mjs'
const item = PRESSURE_CASES.find(c => c.name === 'merge-conflict')
const out = compactGitDiff(item.text)
console.log('diff out len', out.length, 'same', out === item.text)
console.log(JSON.stringify(out.slice(0, 200)))
const r = filterCommandOutput('bash', { command: 'git diff' }, item.text, ['command-smart'])
console.log('smart', r === null ? 'null' : r.adapter + ' ' + r.text.length)
