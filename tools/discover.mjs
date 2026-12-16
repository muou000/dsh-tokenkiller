#!/usr/bin/env node
// Discover missed savings: replay recorded bash/pwsh results through the current filter
// pipeline and report which command families still cost the most tokens.
//
// Usage: node tools/discover.mjs [--workspace <dir>] [--sessions <dir>] [--json] [--top <n>]
//   --workspace   workspace path whose sessions to scan (defaults to the current directory)
//   --sessions    root of the DSH session store (defaults to $DSH_HOME/sessions or ~/.dsh/sessions)
//   --json        print machine-readable JSON instead of the table
//   --top         rows to print (default 20)
//
// Only aggregate byte counts and command categories are printed; output text never is.

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import zlib from 'node:zlib'
import { createConfig, decideCompression } from '../index.js'
import { normalizeCategory } from '../stats-projection.js'
import { failureLines } from '../filter-specs.js'

const argv = process.argv.slice(2)
const flag = name => argv.includes(name)
const option = name => {
  const index = argv.indexOf(name)
  return index >= 0 && argv[index + 1] && !argv[index + 1].startsWith('--') ? argv[index + 1] : null
}

const adaptive = Number(option('--adaptive'))
const config = createConfig(Number.isSafeInteger(adaptive) && adaptive > 0 ? { adaptiveThresholdChars: adaptive } : {})
const MARKER = /\[rtk(?:\/[a-z0-9-]+)?:\s*(\d+)\s+chars(?:,\s*(\d+)\s+bytes)?;/i
const SHELL = new Set(['bash', 'pwsh'])
const bytes = text => Buffer.byteLength(text, 'utf8')

function sessionRoot() {
  const explicit = option('--sessions')
  if (explicit) return explicit
  const home = process.env.DSH_HOME || join(homedir(), '.dsh')
  return join(home, 'sessions')
}

function workspaceKey(path) {
  return '--' + path.replace(/[:\\/]+/g, '-') + '--'
}

function collect(dir, files, depth) {
  let entries
  try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return }
  for (const entry of entries) {
    const path = join(dir, entry.name)
    if (entry.isFile()) {
      if (!entry.name.endsWith('.jsonl.zstd')) continue
      try { files.push({ file: path, size: statSync(path).size }) } catch { /* skip */ }
    } else if (entry.isDirectory() && depth > 0) {
      collect(path, files, depth - 1)
    }
  }
}

// Sessions live two levels deep: <root>/<workspace>/<session>/session.v4.jsonl.zstd.
function sessionFiles(root, filter) {
  const files = []
  if (!existsSync(root)) return files
  for (const name of readdirSync(root)) {
    if (filter && name !== filter) continue
    collect(join(root, name), files, 2)
  }
  return files
}

function* events(file) {
  let text
  try {
    text = typeof zlib.zstdDecompressSync === 'function'
      ? zlib.zstdDecompressSync(readFileSync(file)).toString('utf8')
      : ''
  } catch {
    return
  }
  for (const line of text.split('\n')) {
    if (!line) continue
    try { yield JSON.parse(line) } catch { /* skip malformed */ }
  }
}

function textOf(content) {
  return Array.isArray(content) ? content.filter(block => block?.type === 'text').map(block => block.text).join('') : ''
}

function parseArgs(argsText) {
  if (typeof argsText === 'string') {
    try { return JSON.parse(argsText) } catch { return {} }
  }
  return argsText && typeof argsText === 'object' ? argsText : {}
}

const rows = new Map()
const row = category => {
  let entry = rows.get(category)
  if (!entry) {
    entry = { category, calls: 0, shownBytes: 0, compressedCalls: 0, savedBytes: 0, reducibleCalls: 0, potentialBytes: 0, untouchedCalls: 0, untouchedBytes: 0, belowThresholdCalls: 0 }
    rows.set(category, entry)
  }
  return entry
}

const rawCalls = []

function commandOf(argsText) {
  const args = parseArgs(argsText)
  for (const key of ['command', 'cmd', 'script', 'commandLine']) {
    if (typeof args[key] === 'string') return args[key].replace(/\s+/g, ' ').trim().slice(0, 110)
  }
  return '(no command text)'
}

const toolRows = new Map()

function observeTool(name, text, isError) {
  const key = String(name || 'unknown').toLowerCase()
  const entry = toolRows.get(key) ?? { name: key, calls: 0, bytes: 0, errors: 0 }
  entry.calls++
  entry.bytes += bytes(text)
  if (isError) entry.errors++
  toolRows.set(key, entry)
}

function observe(name, argsText, content, isError) {
  const text = textOf(content)
  observeTool(name, text, isError)
  if (!text) return
  const entry = row(normalizeCategory(name, argsText))
  entry.calls++
  const enabled = config.allowedTools.has('*') || config.allowedTools.has(String(name).toLowerCase())
  if (!enabled) entry.disabled = (entry.disabled ?? 0) + 1
  const shown = bytes(text)
  entry.shownBytes += shown
  const marker = MARKER.exec(text)
  if (marker) {
    const original = Number(marker[2] ?? marker[1])
    entry.compressedCalls++
    entry.savedBytes += Math.max(0, original - shown)
    return
  }
  const note = reason => {
    entry.untouchedCalls++
    entry.untouchedBytes += shown
    if (rawCalls.length < 400) rawCalls.push({ category: entry.category, bytes: shown, command: commandOf(argsText), reason })
  }
  if (isError === true) return note('error-result')
  if (SHELL.has(name) && shown <= config.adaptiveThreshold) {
    entry.belowThresholdCalls++
    return note('below-adaptive')
  }
  const selection = decideCompression({
    toolName: name,
    args: parseArgs(argsText),
    content: Array.isArray(content) ? content : [{ type: 'text', text }],
    value: undefined,
    isError: false,
    config,
    recallId: 'discover-000001',
  })
  if (!selection) return note(failureLines(text).length > 0 ? 'failure-guard' : 'no-adapter')
  const after = bytes(textOf(selection.content))
  entry.reducibleCalls++
  entry.potentialBytes += Math.max(0, shown - after)
}

const filter = flag('--workspace') ? null : workspaceKey(option('--workspace') ?? process.cwd())
const sessions = sessionFiles(sessionRoot(), filter)
for (const session of sessions) {
  const pending = new Map()
  for (const event of events(session.file)) {
    if (event.type === 'step/end') { pending.clear(); continue }
    if (event.type === 'tool/call') {
      const data = event.data || {}
      if (typeof data.callId === 'string') pending.set(data.callId, { name: data.name, arguments: data.arguments })
      continue
    }
    if (event.type === 'tool/result') {
      const message = event.data?.message
      const callId = message?.source?.callId
      if (typeof callId !== 'string') continue
      const call = pending.get(callId)
      if (!call) continue
      pending.delete(callId)
      observe(call.name, call.arguments, message.content, message.isError)
      continue
    }
    if (event.type === 'tool/ptc-dispatch') {
      const data = event.data || {}
      observe(data.name, data.arguments, data.content, data.isError)
    }
  }
}

if (flag('--tools')) {
  const tools = [...toolRows.values()].sort((a, b) => b.bytes - a.bytes)
  const width = Math.max(6, ...tools.map(item => item.name.length))
  const total = tools.reduce((sum, item) => sum + item.bytes, 0)
  process.stdout.write('sessions scanned: ' + sessions.length + '\n')
  process.stdout.write('tool'.padEnd(width) + '  calls' + '   bytes'.padStart(10) + '   share' + '   errors\n')
  for (const item of tools) {
    process.stdout.write(item.name.padEnd(width) + '  ' + String(item.calls).padStart(5) + '  ' + String(item.bytes).padStart(9)
      + '  ' + ((item.bytes / total) * 100).toFixed(1).padStart(6) + '%' + '  ' + String(item.errors).padStart(6) + '\n')
  }
  process.stdout.write('total tool bytes: ' + total + '\n')
  process.exit(0)
}

const table = [...rows.values()].sort((a, b) => b.potentialBytes - a.potentialBytes)
const totals = table.reduce((sum, item) => ({
  calls: sum.calls + item.calls,
  shownBytes: sum.shownBytes + item.shownBytes,
  compressedCalls: sum.compressedCalls + item.compressedCalls,
  savedBytes: sum.savedBytes + item.savedBytes,
  reducibleCalls: sum.reducibleCalls + item.reducibleCalls,
  potentialBytes: sum.potentialBytes + item.potentialBytes,
  untouchedCalls: sum.untouchedCalls + item.untouchedCalls,
  untouchedBytes: sum.untouchedBytes + item.untouchedBytes,
  belowThresholdCalls: sum.belowThresholdCalls + item.belowThresholdCalls,
}), { calls: 0, shownBytes: 0, compressedCalls: 0, savedBytes: 0, reducibleCalls: 0, potentialBytes: 0, untouchedCalls: 0, untouchedBytes: 0, belowThresholdCalls: 0 })

if (flag('--json')) {
  process.stdout.write(JSON.stringify({ sessions: sessions.length, config: { thresholdChars: config.thresholdChars, adaptiveThreshold: config.adaptiveThreshold }, totals, rows: table }, null, 2) + '\n')
  process.exit(0)
}

const top = Number(option('--top') ?? 20)
const width = Math.max(8, ...table.map(item => item.category.length))
const line = cells => cells[0].padEnd(width) + '  ' + cells.slice(1).map(cell => String(cell).padStart(10)).join('  ')

process.stdout.write('sessions scanned: ' + sessions.length + ' (root ' + sessionRoot() + ')\n')
process.stdout.write(line(['category', 'calls', 'shown', 'compressed', 'saved', 'reducible', 'potential', 'raw kept']) + '\n')
process.stdout.write('-'.repeat(width + 10 * 7 + 14) + '\n')
for (const item of table.slice(0, top)) {
  process.stdout.write(line([item.category + (item.disabled ? ' (off)' : ''), item.calls, item.shownBytes, item.compressedCalls, item.savedBytes, item.reducibleCalls, item.potentialBytes, item.untouchedBytes]) + '\n')
}
process.stdout.write('-'.repeat(width + 10 * 7 + 14) + '\n')
process.stdout.write(line(['total', totals.calls, totals.shownBytes, totals.compressedCalls, totals.savedBytes, totals.reducibleCalls, totals.potentialBytes, totals.untouchedBytes]) + '\n')
process.stdout.write('\n'
  + 'already saved       ' + totals.savedBytes + ' bytes over ' + totals.compressedCalls + ' compressed calls\n'
  + 'still reducible     ' + totals.potentialBytes + ' bytes over ' + totals.reducibleCalls + ' calls\n'
  + 'kept raw            ' + totals.untouchedBytes + ' bytes over ' + totals.untouchedCalls + ' calls\n'
  + 'below adaptive      ' + totals.belowThresholdCalls + ' calls under ' + config.adaptiveThreshold + ' bytes\n')

if (flag('--explain')) {
  const samples = Number(option('--samples') ?? 12)
  process.stdout.write('\ntop raw outputs\n')
  const only = option('--only')
  const pool = rawCalls.filter(item => !only || item.category === only).sort((a, b) => b.bytes - a.bytes)
  for (const item of pool.slice(0, samples)) {
    process.stdout.write(String(item.bytes).padStart(8) + '  ' + item.reason.padEnd(14) + '  ' + item.command + '\n')
  }
}
