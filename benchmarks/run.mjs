// Emit compressed variants of the benchmark cases, check that key facts survive,
// and report compression latency so perf regressions are visible.
// Usage: node benchmarks/run.mjs [--json]
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { CASES, MUST_CONTAIN, PRESSURE_CASES } from './cases.mjs'
import { REAL_CASES } from './real.mjs'
import { createConfig, decideCompression } from '../index.js'

const config = createConfig({})
const outDir = join(import.meta.dirname, 'out')
mkdirSync(outDir, { recursive: true })
const bytes = text => Buffer.byteLength(text, 'utf8')
const ALL = CASES.concat(PRESSURE_CASES, REAL_CASES)
const rows = []

for (const item of ALL) {
  const isError = /failure|errors/.test(item.name)
  const run = () => decideCompression({
    toolName: item.tool,
    args: { command: item.command },
    content: [{ type: 'text', text: item.text }],
    value: isError ? { exitCode: 1 } : { exitCode: 0 },
    isError,
    config,
    recallId: 'bench-' + item.name,
  })
  const before = process.memoryUsage().heapUsed
  const selection = run()
  const heapDelta = process.memoryUsage().heapUsed - before
  let slowest = 0
  for (let i = 0; i < 5; i++) {
    const started = process.hrtime.bigint()
    run()
    const elapsed = Number(process.hrtime.bigint() - started) / 1e6
    if (elapsed > slowest) slowest = elapsed
  }
  const text = selection ? selection.content.filter(block => block.type === 'text').map(block => block.text).join('') : item.text
  writeFileSync(join(outDir, item.name + '.compressed.txt'), text)
  const tokens = item.mustContain ?? MUST_CONTAIN[item.name] ?? []
  const missing = tokens.filter(token => !text.includes(token))
  if (item.expectUnchanged && selection !== null) missing.push('expected to stay unchanged')
  rows.push({
    name: item.name,
    adapter: selection ? selection.adapter : null,
    inputBytes: bytes(item.text),
    outputBytes: bytes(text),
    ratio: bytes(item.text) ? 1 - bytes(text) / bytes(item.text) : 0,
    missing,
    ms: Number(slowest.toFixed(2)),
    heapKb: Math.round(heapDelta / 1024),
  })
}

if (process.argv.includes('--json')) {
  process.stdout.write(JSON.stringify(rows, null, 2) + '\n')
} else {
  const width = Math.max(...rows.map(row => row.name.length), 4)
  process.stdout.write('case'.padEnd(width) + '     in     out   ratio   ms  heapKB  adapter               missing\n')
  for (const row of rows) {
    process.stdout.write(row.name.padEnd(width) + '  ' + String(row.inputBytes).padStart(6) + '  ' + String(row.outputBytes).padStart(6)
      + '  ' + (row.ratio * 100).toFixed(1).padStart(5) + '%  ' + String(row.ms).padStart(5) + '  ' + String(row.heapKb).padStart(6)
      + '  ' + String(row.adapter ?? '-').padEnd(20) + '  ' + (row.missing.join(', ') || 'none') + '\n')
  }
  const totalIn = rows.reduce((sum, row) => sum + row.inputBytes, 0)
  const totalOut = rows.reduce((sum, row) => sum + row.outputBytes, 0)
  const kept = new Set(ALL.filter(item => item.expectUnchanged).map(item => item.name))
  const compressible = rows.filter(row => !kept.has(row.name))
  const compressibleIn = compressible.reduce((sum, row) => sum + row.inputBytes, 0)
  const compressibleOut = compressible.reduce((sum, row) => sum + row.outputBytes, 0)
  const slowest = Math.max(...rows.map(row => row.ms))
  const missingCount = rows.reduce((sum, row) => sum + row.missing.length, 0)
  process.stdout.write('\ntotal ' + totalIn + ' -> ' + totalOut + ' bytes (' + ((1 - totalOut / totalIn) * 100).toFixed(1) + '% saved), slowest case ' + slowest + ' ms')
  process.stdout.write('\ncompressible cases only: ' + compressibleIn + ' -> ' + compressibleOut + ' bytes (' + ((1 - compressibleOut / compressibleIn) * 100).toFixed(1) + '% saved)')
  process.stdout.write('\nmissing facts: ' + missingCount + '\n')
  if (missingCount > 0) process.exit(1)
}
