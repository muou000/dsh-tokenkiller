// Post-hoc field analysis: replay the shell outputs of a real work session through the
// current pipeline and report what compression would have saved, without re-executing it.
// Usage: node benchmarks/field.mjs [--match <substring>] [--sessions <dir>] [--json]
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import zlib from 'node:zlib'
import { createConfig, decideCompression } from '../index.js'

const argv = process.argv.slice(2)
const option = name => { const index = argv.indexOf(name); return index >= 0 ? argv[index + 1] : null }
const match = option('--match') ?? 'dsh-field'
const config = createConfig({})
const bytes = text => Buffer.byteLength(text, 'utf8')
const MARKER = /\[rtk(?:\/[a-z0-9-]+)?:\s*(\d+)\s+chars(?:,\s*(\d+)\s+bytes)?;/i

// Subagent work lands in its own session file, so every session of the workspace is read.
const root = (option('--sessions') ?? 'C:\\Users\\25137\\.dsh\\sessions\\--D-code-dsh-tokenkiller--').replace(/\\+$/, '')
const files = []
for (const session of readdirSync(root)) {
  for (const entry of readdirSync(join(root, session))) {
    if (!entry.endsWith('.jsonl.zstd')) continue
    const only = option('--session')
    const path = join(root, session, entry)
    if (only && !path.includes(only)) continue
    files.push(path)
  }
}
files.sort((a, b) => a.localeCompare(b))

const rows = []
for (const file of files) {
  const text = zlib.zstdDecompressSync(readFileSync(file)).toString('utf8')
  const pending = new Map()
  for (const line of text.split('\n')) {
    if (!line) continue
    let event
    try { event = JSON.parse(line) } catch { continue }
    if (event.type === 'step/end') { pending.clear(); continue }
    if (event.type === 'tool/call') {
      const data = event.data || {}
      if (typeof data.callId === 'string') pending.set(data.callId, { name: data.name, arguments: data.arguments })
      continue
    }
    // PTC scripts run shell tools nested, and those land as dispatch events instead of
    // tool/call + tool/result pairs.
    if (event.type === 'tool/ptc-dispatch') {
      const data = event.data || {}
      const nested = String(data.name || '').toLowerCase()
      if (!['pwsh', 'bash', 'read'].includes(nested)) continue
      const argsText = typeof data.arguments === 'string' ? data.arguments : JSON.stringify(data.arguments ?? {})
      if (!argsText.includes(match)) continue
      const body = Array.isArray(data.content) ? data.content.filter(b => b?.type === 'text').map(b => b.text).join('') : ''
      if (!body) continue
      const selection = decideCompression({ toolName: nested, args: data.arguments ?? {}, content: [{ type: 'text', text: body }], value: undefined, isError: false, config, recallId: 'field' })
      const out = selection ? selection.content.map(block => block.text).join('') : body
      rows.push({
        name: nested, command: String(JSON.parse(argsText).command ?? '').replace(/\s+/g, ' ').slice(0, 80),
        raw: bytes(body), out: bytes(out), adapter: selection ? selection.adapter : null, alreadyCompressed: MARKER.test(body),
      })
      continue
    }
    if (event.type !== 'tool/result') continue
    const call = pending.get(event.data?.message?.source?.callId)
    if (!call) continue
    const argsText = typeof call.arguments === 'string' ? call.arguments : JSON.stringify(call.arguments ?? {})
    if (!argsText.includes(match)) continue
    const body = Array.isArray(event.data.message.content) ? event.data.message.content.filter(b => b?.type === 'text').map(b => b.text).join('') : ''
    if (!body) continue
    const live = MARKER.exec(body)
    if (live) {
      const adapter = (body.match(/\[rtk\/([a-z0-9-]+):/) ?? [])[1] ?? 'live'
      rows.push({
        name: call.name, command: String(JSON.parse(argsText).command ?? '').replace(/\s+/g, ' ').slice(0, 80),
        raw: Number(live[2] ?? live[1]), out: bytes(body), adapter, alreadyCompressed: true,
      })
      continue
    }
    const selection = decideCompression({
      toolName: call.name, args: JSON.parse(argsText), content: [{ type: 'text', text: body }],
      value: undefined, isError: false, config, recallId: 'field',
    })
    const out = selection ? selection.content.map(block => block.text).join('') : body
    rows.push({
      name: call.name,
      command: String(JSON.parse(argsText).command ?? '').replace(/\s+/g, ' ').slice(0, 80),
      raw: bytes(body), out: bytes(out), adapter: selection ? selection.adapter : null, alreadyCompressed: false,
    })
  }
}

const raw = rows.reduce((sum, row) => sum + row.raw, 0)
const out = rows.reduce((sum, row) => sum + row.out, 0)
mkdirSync(join(import.meta.dirname, 'out'), { recursive: true })
writeFileSync(join(import.meta.dirname, 'out', 'field-transcript.txt'),
  rows.map(row => row.command + '\n  ' + row.raw + ' -> ' + row.out + ' (' + (row.adapter ?? 'none') + ')').join('\n') + '\n')

if (argv.includes('--json')) {
  process.stdout.write(JSON.stringify({ sessions: files.length, calls: rows.length, raw, out, saved: raw - out, ratio: raw ? 1 - out / raw : 0, rows }, null, 2) + '\n')
} else {
  for (const row of rows) {
    process.stdout.write(String(row.raw).padStart(7) + ' -> ' + String(row.out).padStart(6) + '  ' + String(row.adapter ?? '-').padEnd(16) + ' ' + row.name.padEnd(10) + ' ' + row.command + '\n')
  }
  process.stdout.write('\ncalls ' + rows.length + ', raw ' + raw + ' -> ' + out + ' bytes (' + ((1 - out / raw) * 100).toFixed(1) + '% saved)\n')
  process.stdout.write('already compressed by the live plugin: ' + rows.filter(row => row.alreadyCompressed).length + '\n')
}
