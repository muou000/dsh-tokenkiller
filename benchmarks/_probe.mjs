import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import zlib from 'node:zlib'

const root = 'C:\\Users\\25137\\.dsh\\sessions\\--D-code-dsh-tokenkiller--'
const files = []
for (const session of readdirSync(root)) for (const entry of readdirSync(join(root, session))) if (entry.endsWith('.jsonl.zstd')) files.push(join(root, session, entry))
const bytes = text => Buffer.byteLength(text, 'utf8')
const rows = { threshold: [4000, 8000, 12000, 16000, 24000], total: 0, above: {} }
const jsonAbove = {}
for (const t of rows.threshold) { rows.above[t] = 0; jsonAbove[t] = 0 }
for (const file of files) {
  let text
  try { text = zlib.zstdDecompressSync(readFileSync(file)).toString('utf8') } catch { continue }
  const pending = new Map()
  for (const line of text.split('\n')) {
    if (!line) continue
    let event
    try { event = JSON.parse(line) } catch { continue }
    if (event.type === 'step/end') { pending.clear(); continue }
    if (event.type === 'tool/call') { const d = event.data || {}; if (typeof d.callId === 'string') pending.set(d.callId, d.name); continue }
    if (event.type !== 'tool/result') continue
    const message = event.data?.message
    const name = pending.get(message?.source?.callId)
    if (name !== 'run_code') continue
    pending.delete(message.source.callId)
    const body = Array.isArray(message.content) ? message.content.filter(b => b?.type === 'text').map(b => b.text).join('') : ''
    if (!body) continue
    const size = bytes(body)
    rows.total += size
    let isJson = false
    try { JSON.parse(body); isJson = true } catch { /* not json */ }
    for (const t of rows.threshold) if (size > t) { rows.above[t] += size; if (isJson) jsonAbove[t] += size }
  }
}
console.log('run_code total bytes', rows.total)
for (const t of rows.threshold) console.log('above', String(t).padStart(6), 'bytes', String(rows.above[t]).padStart(9), 'json', String(jsonAbove[t]).padStart(9), 'windowable', String(rows.above[t] - jsonAbove[t]).padStart(9))
