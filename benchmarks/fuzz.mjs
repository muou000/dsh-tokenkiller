// Randomised invariant check for the compression pipeline.
// Usage: node benchmarks/fuzz.mjs [iterations] [--seed N]
import { createConfig, decideCompression } from '../index.js'
import { filterCommandOutput } from '../command-filters.js'
import { failureLines } from '../filter-specs.js'

const config = createConfig({})
let seed = Number(process.argv[3] ?? 20261216) >>> 0
const iterations = Number(process.argv[2] ?? 500)
const random = () => {
  seed = (seed * 1664525 + 1013904223) >>> 0
  return seed / 0x100000000
}
const pick = list => list[Math.floor(random() * list.length)]
const bytes = text => Buffer.byteLength(text, 'utf8')

const WORD = ['ok', 'done', 'error:', 'failed', 'step', 'warning:', 'panic:', '构建', '🧹', '[exit code: 1]', '##[error]', 'assert', '2 !== 3', 'INFO', '']

function randomLine() {
  const parts = []
  const length = 1 + Math.floor(random() * 8)
  for (let i = 0; i < length; i++) parts.push(pick(WORD))
  let line = parts.join(pick([' ', '  ', '\t', ' | ', '']))
  if (random() < 0.05) line = line.repeat(1 + Math.floor(random() * 200))
  return line
}

function randomInput() {
  const kind = pick(['lines', 'longline', 'json', 'jsonish', 'ansi', 'crlf', 'blocks', 'emptyish'])
  if (kind === 'lines') return Array.from({ length: 1 + Math.floor(random() * 400) }, randomLine).join('\n')
  if (kind === 'crlf') return Array.from({ length: 1 + Math.floor(random() * 200) }, randomLine).join('\r\n')
  if (kind === 'longline') return 'x'.repeat(1 + Math.floor(random() * 20000))
  if (kind === 'json') return JSON.stringify({ items: Array.from({ length: 1 + Math.floor(random() * 50) }, (_, i) => ({ id: i, text: randomLine() })) }, null, random() < 0.5 ? 2 : 0)
  if (kind === 'jsonish') return '{"items":[' + randomLine() + ',' + randomLine()
  if (kind === 'ansi') return Array.from({ length: 1 + Math.floor(random() * 100) }, () => '\u001b[31m' + randomLine() + '\u001b[0m').join('\n')
  if (kind === 'blocks') return Array.from({ length: 1 + Math.floor(random() * 40) }, () => [randomLine(), randomLine(), randomLine()].join('\n')).join('\n')
  return random() < 0.5 ? '' : ' \n \n '
}

const COMMANDS = ['git status', 'git diff', 'cargo build', 'npm install', 'ss -tlnp', 'Get-ChildItem -Recurse', 'rg foo', 'node --test', 'pytest', 'cat package.json', '']
let checked = 0
let compressed = 0
const failures = []
for (let i = 0; i < iterations; i++) {
  const text = randomInput()
  const tool = pick(['bash', 'pwsh', 'read', 'run_code'])
  const command = pick(COMMANDS)
  const isError = random() < 0.3
  try {
    const selection = decideCompression({
      toolName: tool, args: { command }, content: [{ type: 'text', text }], value: { exitCode: isError ? 1 : 0 }, isError, config, recallId: 'fuzz-' + i,
    })
    if (selection === null) continue
    compressed++
    const out = selection.content.map(block => block.text).join('')
    if (bytes(out) >= bytes(text)) failures.push({ i, kind: 'grew', tool, command, before: bytes(text), after: bytes(out) })
    const required = failureLines(text)
    const normalise = value => value.replace(/\u001b\[[0-9;]*m/g, '').replace(/\s+/g, ' ').trim()
    // Compacted JSON keeps every value inside the document, so line-level membership no
    // longer applies; structural rewriters (diagnostics, ci-log) also reformat lines.
    let isJson = false
    try { JSON.parse(text); isJson = true } catch { /* not json */ }
    const reformatting = ['diagnostics', 'compact-json', 'json', 'ci-log'].includes(selection.adapter)
    if (required.length > 0 && isError && !isJson && !reformatting) {
      const seen = new Set(out.split('\n').map(normalise))
      const missing = required.filter(line => !seen.has(normalise(line)))
      if (missing.length) failures.push({ i, kind: 'lost-evidence', tool, command, missing: missing.slice(0, 2) })
    }
    // The filter path must obey the same "never longer" rule on its own.
    const filtered = filterCommandOutput(tool, { command }, text)
    if (filtered && bytes(filtered.text) >= bytes(text)) failures.push({ i, kind: 'filter-grew', tool, command })
  } catch (error) {
    failures.push({ i, kind: 'threw', tool, command, message: error.message })
  }
}
checked = iterations

console.log('iterations', checked, 'compressed', compressed, 'failures', failures.length)
for (const failure of failures.slice(0, 5)) console.log('  FAIL', JSON.stringify(failure))
process.exit(failures.length === 0 ? 0 : 1)
