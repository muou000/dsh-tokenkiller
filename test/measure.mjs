import { createConfig, decideCompression } from '../index.js'
import { SAMPLES } from './samples.mjs'

const bytes = text => Buffer.byteLength(text, 'utf8')
const percent = (saved, total) => (total > 0 ? (saved / total) * 100 : 0)
const config = createConfig({})

// Run the same decision the plugin handler uses, so thresholds, adapters and the
// failure-evidence guard are all part of the measured result.
function run(sample) {
  const input = bytes(sample.text)
  const selection = decideCompression({
    toolName: sample.tool,
    args: { command: sample.command },
    content: [{ type: 'text', text: sample.text }],
    value: undefined,
    isError: false,
    config,
    recallId: 'measure-000001',
  })
  if (!selection) return { name: sample.name, input, output: input, adapter: null }
  const text = selection.content.filter(block => block.type === 'text').map(block => block.text).join('')
  return { name: sample.name, input, output: bytes(text), adapter: selection.adapter ?? 'generic' }
}

const rows = SAMPLES.map(run).map(row => ({ ...row, saved: Math.max(0, row.input - row.output), ratio: row.input > 0 ? 1 - row.output / row.input : 0 }))
const jsonMode = process.argv.includes('--json')

const band = row => row.input >= 2000 && row.input < 8000
const totals = {
  samples: rows.length,
  inputBytes: rows.reduce((sum, row) => sum + row.input, 0),
  outputBytes: rows.reduce((sum, row) => sum + row.output, 0),
  compressed: rows.filter(row => row.adapter !== null).length,
  bandSamples: rows.filter(band).length,
  bandInputBytes: rows.filter(band).reduce((sum, row) => sum + row.input, 0),
  bandOutputBytes: rows.filter(band).reduce((sum, row) => sum + row.output, 0),
  bandCompressed: rows.filter(row => band(row) && row.adapter !== null).length,
}
totals.savedBytes = totals.inputBytes - totals.outputBytes

if (jsonMode) {
  process.stdout.write(JSON.stringify({
    config: { thresholdChars: config.thresholdChars, adaptiveThreshold: config.adaptiveThreshold, maxOutputChars: config.maxOutputChars, adaptiveGainRatio: config.adaptiveGainRatio },
    totals: { ...totals, ratio: percent(totals.savedBytes, totals.inputBytes), bandRatio: percent(totals.bandInputBytes - totals.bandOutputBytes, totals.bandInputBytes) },
    rows,
  }, null, 2) + '\n')
  process.exit(0)
}

const nameWidth = Math.max(...rows.map(row => row.name.length), 4)
const line = (cells, widths) => cells.map((cell, i) => i === cells.length - 1 ? String(cell) : String(cell).padEnd(widths[i], ' ')).join('  ')

process.stdout.write(line(['sample', 'in'.padStart(6), 'out'.padStart(6), 'saved'.padStart(6), 'ratio'.padStart(6), 'adapter'], [nameWidth, 6, 6, 6, 6]) + '\n')
process.stdout.write('-'.repeat(nameWidth + 6 * 5 + 12) + '\n')
for (const row of rows.slice().sort((a, b) => b.saved - a.saved)) {
  process.stdout.write(line([
    row.name.padEnd(nameWidth),
    String(row.input).padStart(6),
    String(row.output).padStart(6),
    String(row.saved).padStart(6),
    (row.ratio * 100).toFixed(1).padStart(5) + '%',
    row.adapter ?? '-',
  ], [nameWidth, 6, 6, 6, 6]) + '\n')
}
const summary = [
  '',
  'threshold          ' + config.thresholdChars + ' chars, adaptive ' + config.adaptiveThreshold + ', cap ' + config.maxOutputChars,
  'samples            ' + totals.samples,
  'compressed         ' + totals.compressed,
  'input bytes        ' + totals.inputBytes,
  'output bytes       ' + totals.outputBytes,
  'saved bytes        ' + totals.savedBytes,
  'overall ratio      ' + percent(totals.savedBytes, totals.inputBytes).toFixed(1) + '%',
  'band 2000-8000     ' + totals.bandSamples + ' samples, ' + totals.bandCompressed + ' compressed, '
    + percent(totals.bandInputBytes - totals.bandOutputBytes, totals.bandInputBytes).toFixed(1) + '% saved ('
    + (totals.bandInputBytes - totals.bandOutputBytes) + ' of ' + totals.bandInputBytes + ' bytes)',
  'uncompressed       ' + rows.filter(row => row.adapter === null).map(row => row.name).join(', '),
]
process.stdout.write(summary.join('\n') + '\n')
