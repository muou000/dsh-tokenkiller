// Emit compressed variants of the benchmark cases and check that key facts survive.
// Usage: node benchmarks/run.mjs [--json]
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { CASES, MUST_CONTAIN } from './cases.mjs'
import { createConfig, decideCompression } from '../index.js'

const config = createConfig({})
const outDir = join(import.meta.dirname, 'out')
mkdirSync(outDir, { recursive: true })
const bytes = text => Buffer.byteLength(text, 'utf8')
const rows = []

for (const item of CASES) {
  const isError = /failure|errors/.test(item.name)
  const selection = decideCompression({
    toolName: item.tool,
    args: { command: item.command },
    content: [{ type: 'text', text: item.text }],
    value: isError ? { exitCode: 1 } : { exitCode: 0 },
    isError,
    config,
    recallId: 'bench-' + item.name,
  })
  const text = selection ? selection.content.filter(block => block.type === 'text').map(block => block.text).join('') : item.text
  writeFileSync(join(outDir, item.name + '.compressed.txt'), text)
  const missing = (MUST_CONTAIN[item.name] ?? []).filter(token => !text.includes(token))
  rows.push({
    name: item.name,
    adapter: selection ? selection.adapter : null,
    inputBytes: bytes(item.text),
    outputBytes: bytes(text),
    ratio: bytes(item.text) ? 1 - bytes(text) / bytes(item.text) : 0,
    missing,
  })
}

if (process.argv.includes('--json')) {
  process.stdout.write(JSON.stringify(rows, null, 2) + '\n')
} else {
  const width = Math.max(...rows.map(row => row.name.length), 4)
  process.stdout.write('case'.padEnd(width) + '     in     out   ratio  adapter               missing\n')
  for (const row of rows) {
    process.stdout.write(row.name.padEnd(width) + '  ' + String(row.inputBytes).padStart(6) + '  ' + String(row.outputBytes).padStart(6)
      + '  ' + (row.ratio * 100).toFixed(1).padStart(5) + '%  ' + String(row.adapter ?? '-').padEnd(20) + '  ' + (row.missing.join(', ') || 'none') + '\n')
  }
  const totalIn = rows.reduce((sum, row) => sum + row.inputBytes, 0)
  const totalOut = rows.reduce((sum, row) => sum + row.outputBytes, 0)
  process.stdout.write('\ntotal ' + totalIn + ' -> ' + totalOut + ' bytes (' + ((1 - totalOut / totalIn) * 100).toFixed(1) + '% saved)\n')
}
