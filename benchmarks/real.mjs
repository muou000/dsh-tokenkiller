// Real outputs captured from actual commands (git merge conflict, node --test, PowerShell listing).
// Keeping them in the repo makes the benchmark reflect real noise instead of hand-written samples.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const dir = join(import.meta.dirname, 'real')
const read = name => readFileSync(join(dir, name), 'utf8')

export const REAL_CASES = [
  { name: 'real-git-status', tool: 'bash', command: 'git status', text: read('git-status.txt'), expectUnchanged: true,
    mustContain: ['Unmerged paths'],
    facts: [['how many unmerged files', '30'], ['branch', 'master']] },
  { name: 'real-git-diff', tool: 'bash', command: 'git diff', text: read('git-diff.txt'),
    mustContain: ['<<<<<<< HEAD', 'feature/refactor', 'src/module-1.js'],
    facts: [['first conflicted file', 'src/module-1.js'], ['incoming branch', 'feature/refactor']] },
  { name: 'real-git-log', tool: 'bash', command: 'git log --stat -n 15', text: read('git-log.txt'),
    mustContain: ['fix: raise value and add patch flag', 'docs: changelog entry 40'],
    facts: [['latest commit subject', 'fix: raise value and add patch flag'], ['previous subject', 'docs: changelog entry 40']] },
  { name: 'real-node-test', tool: 'bash', command: 'node --test test/many.test.mjs', text: read('node-test-many.txt'),
    mustContain: ['pass 200', 'fail 2', '2 !== 3', 'many.test.mjs:4'],
    facts: [['passing count', '200'], ['failing count', '2'], ['assertion detail', '2 !== 3'], ['failure location', 'many.test.mjs:4']] },
  { name: 'real-dir-listing', tool: 'pwsh', command: 'Get-ChildItem -Recurse -File node_modules | Select-Object -First 600 FullName,Length', text: read('dir-listing.txt'),
    mustContain: ['602 rows', 'node_modules', '.modules.yaml'],
    facts: [['how many rows', '602'], ['first listed file', '.modules.yaml']] },
  { name: 'real-node-test-failing', tool: 'bash', command: 'node --test test/unit.test.mjs', text: read('node-test-failing.txt'),
    mustContain: ['✖ subtract 5 - 3', '✖ truncate keeps within limit', '3 !== 2', 'abcdef...', 'fail 3'],
    facts: [['failing test names', 'subtract 5 - 3 and truncate keeps within limit'], ['first assertion', '3 !== 2'], ['fail count', '3']] },
  { name: 'real-node-trace', tool: 'bash', command: 'node deep-fail.mjs', text: read('node-trace.txt'), expectUnchanged: true,
    mustContain: ['ECONNREFUSED 127.0.0.1:5432'],
    facts: [['error message', 'ECONNREFUSED 127.0.0.1:5432']] },
]
