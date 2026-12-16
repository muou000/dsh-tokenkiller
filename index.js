import { DEFAULT_FILTER_PIPELINE, FILTER_METHODS, canFilterFailedDiagnostics, canFilterFailedTestOutput, filterCommandOutput } from './command-filters.js'
import { failureLines, protectedLines } from './filter-specs.js'
import { createStatsProjection } from './stats-projection.js'

const DEFAULTS = {
  thresholdChars: 8000,
  maxOutputChars: 5000,
  maxStoredChars: 1000000,
  maxStoredResults: 100,
  recallPageChars: 20000,
  adaptiveThresholdChars: 2000,
  adaptiveGainRatio: 0.15,
  toolNames: 'bash,pwsh,read,run_code',
  filterPipeline: DEFAULT_FILTER_PIPELINE,
}

export const name = 'dsh-tokenkiller'
export const inject = ['tools', 'sessionProjections']

// Shell tools get the command adapters; other text tools only get line windows.
const SHELL_TOOLS = new Set(['bash', 'pwsh'])
// Tools whose results are line-addressed and can be re-asked for a line range.
const LINE_ADDRESSABLE = new Set(['read'])
// Tools where the cheap recovery is to run the inner call again with a narrower print.
const RERUN_HINT = new Set(['run_code'])

// Anything that opens with a brace is treated as structured: a payload that fails to parse
// (truncated stream, concatenated documents) must not be cut mid-structure either.
function looksStructured(text) {
  const head = text.trimStart().charAt(0)
  return head === '{' || head === '['
}

/** Re-serialise a JSON object compactly and shorten very long string values.
 *  Structure and keys survive, and the marker travels as a _rtk field so the payload
 *  stays machine-parseable. Arrays and unparseable input are left untouched. */
function compactStructured(text, info) {
  if (text.length > 2000000) return null
  let parsed
  try { parsed = JSON.parse(text) } catch { return null }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const shrink = value => {
    if (typeof value === 'string') {
      if (value.length <= 400) return value
      return value.slice(0, 200) + '...[+' + (value.length - 200) + ' chars]'
    }
    if (Array.isArray(value)) return value.map(shrink)
    if (value !== null && typeof value === 'object') {
      const out = {}
      for (const key of Object.keys(value)) out[key] = shrink(value[key])
      return out
    }
    return value
  }
  const shrunk = shrink(parsed)
  const notice = recallNotice(info.originalChars, info.beforeBytes, info.recallId, 'json')
  shrunk._rtk = notice.trim()
  const candidate = JSON.stringify(shrunk)
  if (candidate.length >= text.length) return null
  return candidate
}

const OMIT_MARKER = String.fromCharCode(10, 10) + '[... output omitted ...]' + String.fromCharCode(10, 10)
const TEXT_SCHEMA = { type: 'string' }

function ownerOf(exec) {
  return exec.agent?.id ?? 'standalone'
}

function hasStructuredShellFailure(name, value) {
  if (name !== 'bash' && name !== 'pwsh') return false
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  return value.kind === 'promoted'
    || (typeof value.exitCode === 'number' && value.exitCode !== 0)
    || (typeof value.signal === 'string' && value.signal.length > 0)
    || value.timedOut === true
    || value.aborted === true
    || (typeof value.stopped === 'string' && value.stopped.length > 0)
    || value.sandbox?.denied === true
    || value.sandbox?.runnerFailed === true
}

function hasShellInterruption(name, value) {
  if (name !== 'bash' && name !== 'pwsh') return false
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  return value.kind === 'promoted'
    || (typeof value.signal === 'string' && value.signal.length > 0)
    || value.timedOut === true
    || value.aborted === true
    || (typeof value.stopped === 'string' && value.stopped.length > 0)
    || value.sandbox?.denied === true
    || value.sandbox?.runnerFailed === true
}

function assertConfig(config) {
  const resolved = { ...DEFAULTS, ...config }
  for (const key of ['thresholdChars', 'maxOutputChars', 'maxStoredChars', 'maxStoredResults', 'recallPageChars']) {
    if (!Number.isSafeInteger(resolved[key]) || resolved[key] < 0) {
      throw new TypeError(`dsh-tokenkiller: ${key} must be a non-negative safe integer`)
    }
  }
  if (resolved.thresholdChars < 512 || resolved.maxOutputChars < 256 || resolved.recallPageChars < 256) {
    throw new TypeError('dsh-tokenkiller: thresholdChars must be at least 512; maxOutputChars and recallPageChars must be at least 256')
  }
  if (resolved.maxOutputChars >= resolved.thresholdChars) {
    throw new TypeError('dsh-tokenkiller: maxOutputChars must be smaller than thresholdChars')
  }
  if (!Number.isSafeInteger(resolved.adaptiveThresholdChars) || resolved.adaptiveThresholdChars < 0) {
    throw new TypeError('dsh-tokenkiller: adaptiveThresholdChars must be a non-negative safe integer')
  }
  if (!(typeof resolved.adaptiveGainRatio === 'number' && resolved.adaptiveGainRatio >= 0 && resolved.adaptiveGainRatio <= 1)) {
    throw new TypeError('dsh-tokenkiller: adaptiveGainRatio must be a number between 0 and 1')
  }
  if (typeof resolved.toolNames !== 'string') throw new TypeError('dsh-tokenkiller: toolNames must be a comma-separated string')
  if (typeof resolved.filterPipeline !== 'string') throw new TypeError('dsh-tokenkiller: filterPipeline must be a comma-separated string')
  const pipelineMethods = resolved.filterPipeline.split(',').map(name => name.trim()).filter(Boolean)
  const unsupportedMethods = pipelineMethods.filter(name => !FILTER_METHODS.has(name))
  if (unsupportedMethods.length) throw new TypeError('dsh-tokenkiller: unsupported filter methods: ' + unsupportedMethods.join(', '))
  return {
    ...resolved,
    allowedTools: new Set(resolved.toolNames.split(',').map(name => name.trim().toLowerCase()).filter(Boolean)),
    adaptiveThreshold: Math.min(resolved.adaptiveThresholdChars, resolved.thresholdChars),
    pipelineMethods,
  }
}

function codePoints(text) {
  return Array.from(text)
}

function lineAwareHead(points, budget) {
  const end = Math.min(points.length, budget)
  const minimum = Math.floor(end * 0.65)
  for (let i = end - 1; i >= minimum; i--) {
    if (points[i] === String.fromCharCode(10)) return i + 1
  }
  return end
}

function lineAwareTail(points, budget) {
  const start = Math.max(0, points.length - budget)
  const maximum = Math.min(points.length, start + Math.floor(budget * 0.35))
  for (let i = start; i < maximum; i++) {
    if (points[i] === String.fromCharCode(10)) return i + 1
  }
  return start
}

/** Trim long text while retaining every non-text block and its order. */
export function compressContent(content, maxOutputChars, recallId, originalChars, originalBytes = 0, adapter = null) {
  const total = content.reduce((sum, block) => sum + (block.type === 'text' ? codePoints(block.text).length : 0), 0)
  if (total <= maxOutputChars) return null

  const notice = recallNotice(originalChars, originalBytes, recallId, adapter)
  const available = Math.max(0, maxOutputChars - codePoints(notice).length - codePoints(OMIT_MARKER).length)
  const points = codePoints(content.filter(block => block.type === 'text').map(block => block.text).join(''))
  const removeStart = lineAwareHead(points, Math.floor(available * 0.68))
  const removeEnd = lineAwareTail(points, available - Math.floor(available * 0.68))
  if (removeStart >= removeEnd) return null

  const output = []
  let consumed = 0
  let markerInserted = false
  for (const block of content) {
    if (block.type !== 'text') {
      output.push(block)
      continue
    }
    const blockPoints = codePoints(block.text)
    const start = consumed
    const end = start + blockPoints.length
    const headEnd = Math.min(blockPoints.length, Math.max(0, removeStart - start))
    const tailStart = Math.min(blockPoints.length, Math.max(0, removeEnd - start))
    const intersects = start < removeEnd && end > removeStart
    const marker = intersects && !markerInserted ? OMIT_MARKER + notice : ''
    if (marker) markerInserted = true
    const text = blockPoints.slice(0, headEnd).join('') + marker + blockPoints.slice(tailStart).join('')
    if (text.length > 0) output.push({ ...block, text })
    consumed = end
  }
  return markerInserted ? output : null
}

function textOfContent(content) {
  return content.filter(block => block.type === 'text').map(block => block.text).join('')
}

function recallNotice(originalChars, originalBytes, recallId, adapter, detail) {
  const tag = adapter ? 'rtk/' + adapter : 'rtk'
  const middle = detail ? '; ' + detail : ''
  return '\n\n[' + tag + ': ' + originalChars + ' chars, ' + originalBytes + ' bytes' + middle + '; restore with rtk_recall id=' + recallId + ']\n\n'
}

/** Keep every required line, then spend the remaining budget on a head and a tail. */
function keepLinesCompress(text, limit, noticeFor, required) {
  const lines = text.split('\n')
  if (lines.length < 4) return null
  const sizes = new Array(lines.length)
  // Pure ASCII output (the usual case) has one byte per character, so the per-line byte
  // count is free; only mixed content pays for a real UTF-8 measurement.
  const ascii = !/[^\x00-\x7F]/.test(text)
  for (let i = 0; i < lines.length; i++) sizes[i] = (ascii ? lines[i].length : Buffer.byteLength(lines[i], 'utf8')) + 1
  const requiredSet = new Set(required)
  const keep = new Array(lines.length).fill(false)
  let used = 0
  if (requiredSet.size > 0) {
    const normalized = lines.map(normalizeEvidence)
    for (let i = 0; i < lines.length; i++) {
      if (!requiredSet.has(normalized[i])) continue
      keep[i] = true
      used += sizes[i]
    }
  }
  const remaining = limit - 200 - used
  if (remaining <= 0) return null
  const headBudget = Math.floor(remaining * 0.68)
  let acc = 0
  for (let i = 0; i < lines.length; i++) {
    if (keep[i]) continue
    if (acc + sizes[i] > headBudget) break
    keep[i] = true
    acc += sizes[i]
  }
  const tailBudget = remaining - acc
  acc = 0
  for (let i = lines.length - 1; i >= 0; i--) {
    if (keep[i]) continue
    if (acc + sizes[i] > tailBudget) break
    keep[i] = true
    acc += sizes[i]
  }
  let omitted = 0
  for (const flag of keep) if (!flag) omitted++
  if (omitted === 0) return null
  const ranges = []
  let runStart = 0
  for (let i = 0; i <= keep.length; i++) {
    const kept = i < keep.length && keep[i]
    if (kept && runStart === 0) runStart = i + 1
    if (!kept && runStart > 0) { ranges.push([runStart, i]); runStart = 0 }
  }
  const notice = noticeFor({ ranges, totalLines: lines.length, omitted })
  const output = []
  let marked = false
  for (let i = 0; i < lines.length; i++) {
    if (keep[i]) { output.push(lines[i]); continue }
    if (!marked) {
      output.push('')
      output.push('[... ' + omitted + ' lines omitted ...]')
      marked = true
    }
  }
  return { text: output.join('\n') + notice, ranges, omitted, totalLines: lines.length }
}

function lineHintFor(tool) {
  if (LINE_ADDRESSABLE.has(tool)) return 'read'
  if (RERUN_HINT.has(tool)) return 'rerun'
  return null
}

/** Name the kept line ranges and, when possible, how to fetch the gap cheaply. */
function windowDetail({ ranges, totalLines }, hint) {
  if (!ranges || ranges.length === 0) return ''
  const parts = ranges.map(([start, end]) => (start === end ? String(start) : start + '-' + end))
  let gap = 0
  let cursor = 1
  for (const [start, end] of ranges) {
    if (start > cursor) { gap = cursor; break }
    cursor = end + 1
  }
  if (gap === 0 && cursor <= totalLines) gap = cursor
  const advice = gap === 0 ? ''
    : hint === 'read' ? '; read the gap with offset=' + gap
      : hint === 'rerun' ? '; re-run the inner call printing only the part you need'
        : ''
  return 'lines ' + parts.join(',') + ' of ' + totalLines + ' kept' + advice
}

/** Build compacted content for one result, or null when nothing can be saved. */
export function selectCompression(content, info) {
  const config = info.config
  const shell = info.shell !== false
  const single = content.length === 1 && content[0].type === 'text'
  const allowFailure = info.allowFailure === true
  const filtered = shell && single
    ? filterCommandOutput(info.toolName, info.args, info.text, config.pipelineMethods, { allowFailure, budget: config.maxOutputChars })
    : null
  const adapter = filtered === null ? null : filtered.adapter
  const baseNotice = recallNotice(info.originalChars, info.beforeBytes, info.recallId, adapter)
  if (!single) {
    // Multi-block results keep the block-aware path so non-text blocks survive in order.
    const compressed = compressContent(content, config.maxOutputChars, info.recallId, info.originalChars, info.beforeBytes, adapter)
    return compressed === null ? null : { content: compressed, adapter }
  }
  const body = filtered === null ? info.text : filtered.text
  if (Buffer.byteLength(body, 'utf8') + Buffer.byteLength(baseNotice, 'utf8') <= config.maxOutputChars) {
    return filtered === null ? null : { content: [{ ...content[0], text: body + baseNotice }], adapter }
  }
  const noticeFor = window => recallNotice(info.originalChars, info.beforeBytes, info.recallId, adapter, shell ? '' : windowDetail(window, info.hint ?? null))
  const limited = keepLinesCompress(body, config.maxOutputChars, noticeFor, info.required ?? [])
  if (limited !== null) return { content: [{ ...content[0], text: limited.text }], adapter }
  const compressed = compressContent(content, config.maxOutputChars, info.recallId, info.originalChars, info.beforeBytes, adapter)
  return compressed === null ? null : { content: compressed, adapter }
}

// Timestamps, column padding and repeated-identical lines may be rewritten by filters,
// so evidence is compared after normalising whitespace and ISO timestamps.
function normalizeEvidence(text) {
  return text.replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z\s?/, '').replace(/\s+/g, ' ').trim()
}

function keepsFailureEvidence(before, after) {
  const required = failureLines(before).map(normalizeEvidence).filter(Boolean)
  if (!required.length) return true
  const seen = new Set(after.split('\n').map(normalizeEvidence).filter(Boolean))
  return required.every(line => seen.has(line))
}

/** Small outputs are only shortened when the adapter saves enough to be worth the marker. */
function meetsAdaptiveGain(content, beforeBytes, config) {
  const afterBytes = Buffer.byteLength(textOfContent(content), 'utf8')
  const saved = beforeBytes - afterBytes
  return saved >= Math.max(200, Math.ceil(beforeBytes * config.adaptiveGainRatio))
}

function renderJson(value) {
  return [{ type: 'text', text: JSON.stringify(value, null, 2) }]
}

function registerJsonTool(ctx, definition) {
  const { resultSchema, ...tool } = definition
  ctx.tools.register({
    ...tool,
    output: { schema: resultSchema, render: (_args, value) => renderJson(value) },
  })
}

/**
 * Decide whether one tool result can be shortened, and produce the replacement content.
 * Exported so tests and the measurement harness exercise the exact handler rules.
 */
export function decideCompression({ toolName, args, content, value, isError, config, recallId }) {
  const text = textOfContent(content)
  const originalChars = codePoints(text).length
  const beforeBytes = Buffer.byteLength(text, 'utf8')
  const tool = String(toolName).toLowerCase()
  if (!SHELL_TOOLS.has(tool)) {
    // File-like tools keep their own content: only results above thresholdChars are windowed,
    // and a JSON payload is left intact because its structure is the answer.
    if (isError === true || beforeBytes <= config.thresholdChars) return null
    if (looksStructured(text)) {
      const compacted = compactStructured(text, { originalChars, beforeBytes, recallId })
      return compacted === null ? null : { content: [{ ...content[0], text: compacted }], adapter: 'json' }
    }
    // Log-like tools keep their diagnostic lines; a line-addressed reader does not need the guard.
    const required = RERUN_HINT.has(tool) ? failureLines(text).map(normalizeEvidence) : []
    const selection = selectCompression(content, { toolName, args, text, originalChars, beforeBytes, config, recallId, shell: false, hint: lineHintFor(tool), required })
    if (!selection) return null
    if (required.length && !keepsFailureEvidence(text, textOfContent(selection.content))) return null
    return selection
  }
  const safeFailureOutput = canFilterFailedTestOutput(args, text) || canFilterFailedDiagnostics(args, text)
  // Error results pass straight through unless their diagnostics can be proven to survive.
  if (isError && !safeFailureOutput && failureLines(text).length === 0) return null
  // Oversized outputs are always shortened; smaller ones only when a command adapter pays off.
  // Size gates are measured in UTF-8 bytes so CJK and emoji output is not under-counted.
  const oversized = beforeBytes > config.thresholdChars
  if (!oversized && beforeBytes <= config.adaptiveThreshold) return null

  const lower = text.toLowerCase()
  const exitMarker = lower.lastIndexOf('[exit code:')
  const exitCode = exitMarker >= 0 ? Number.parseInt(lower.slice(exitMarker + 11).trim(), 10) : 0
  const statusMarkers = ['[killed by signal:', '[timed out after ', '[stopped:', '[sandbox:', '[still running after ']
  const failureWords = ['error', 'fatal', 'failed', 'failure', 'panic', 'exception']
  // Word heuristics only apply when the tool gave us no exit status at all: a directory
  // listing that happens to contain "error" in a path is not a failed command.
  const hasExitStatus = typeof value === 'object' && value !== null
    && (typeof value.exitCode === 'number' || typeof value.signal === 'string'
      || value.timedOut === true || value.aborted === true || typeof value.stopped === 'string')
  const reliableStatus = hasExitStatus || exitMarker >= 0
  const failure = hasStructuredShellFailure(toolName, value)
    || (Number.isFinite(exitCode) && exitCode !== 0)
    || statusMarkers.some(marker => lower.includes(marker))
    || (!reliableStatus && failureWords.some(word => lower.includes(word)))
  if (hasShellInterruption(toolName, value)) return null
  // Failing output may still be shortened, but every failure line must survive verbatim.
  const verifyEvidence = failure && !safeFailureOutput

  // Diagnostic lines are required for every shell result: adapters may reformat them, but
  // the window must never silently cut one out of the middle of a failing log.
  const required = failureLines(text).map(normalizeEvidence)
  const selection = selectCompression(content, {
    toolName, args, text, originalChars, beforeBytes, config, recallId,
    // A successful command lets adapters run even if its text mentions "error";
    // a failing one runs only when the caller verifies that its diagnostics survive.
    allowFailure: verifyEvidence || !failure,
    required,
  })
  if (!selection) return null
  if (!oversized && !meetsAdaptiveGain(selection.content, beforeBytes, config)) return null
  // Diff, search and diagnostic adapters rewrite lines on purpose; the plain window path
  // must always prove that no diagnostic line disappeared.
  const REFORMATTING = new Set(['git-diff', 'git-log', 'search-group', 'diagnostics', 'ci-log', 'json', 'compact-json'])
  const structural = selection.adapter !== null && REFORMATTING.has(selection.adapter)
  // Failed results must prove their diagnostics survived; successful output only needs the
  // proof when it is being cut by the plain window (adapters keep their own structure).
  const mustVerify = verifyEvidence || (isError === true && required.length > 0) || (selection.adapter === null && required.length > 0)
  if (mustVerify && !structural && !keepsFailureEvidence(text, textOfContent(selection.content))) return null
  return {...selection, text, originalChars }
}

export function createConfig(rawConfig = {}) {
  return assertConfig(rawConfig)
}

export function apply(ctx, rawConfig = {}) {
  const config = assertConfig(rawConfig)
  const projectionRegistration = ctx.sessionProjections.register(createStatsProjection(config.thresholdChars, config.adaptiveThreshold))
  ctx.effect(() => () => { void projectionRegistration.then(handle => handle.dispose()).catch(() => {}) }, 'dsh-tokenkiller: statistics projection')
  const originals = new Map()
  const instanceId = globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
  let nextId = 1
  let storedChars = 0

  const permitted = exec => {
    const name = exec.name.toLowerCase()
    return config.allowedTools.has('*') ? !name.startsWith('rtk_') : config.allowedTools.has(name)
  }

  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next()
    // A value replacement must be re-rendered by DSH. Never overwrite it with the old content.
    if (Object.hasOwn(decision, 'value')) return decision
    if (decision.kind !== 'accept' || exec.agent === undefined || !permitted(exec)) return decision
    if (exec.arguments?.run_in_background === true) return decision

    const currentContent = decision.content ?? result.content
    if (!Array.isArray(currentContent)) return decision
    const text = textOfContent(currentContent)
    const originalChars = codePoints(text).length
    if (originalChars <= config.adaptiveThreshold) return decision
    if (originals.size >= config.maxStoredResults || storedChars + originalChars > config.maxStoredChars) {
      return decision
    }

    const id = 'rtk-' + instanceId + '-' + String(nextId++).padStart(6, '0')
    const selection = decideCompression({
      toolName: exec.name, args: exec.arguments, content: currentContent, value: result.value,
      isError: result.isError === true, config, recallId: id,
    })
    if (!selection) return decision

    originals.set(id, { owner: ownerOf(exec), text, originalChars })
    storedChars += originalChars
    return { ...decision, content: selection.content }
  }, true)

  registerJsonTool(ctx, {
    name: 'rtk_recall',
    description: 'Recover a page of original text from a compressed result. Use the id in its RTK marker and repeat with nextOffset until complete.',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Recovery id from the RTK marker.' },
        offset: { type: 'integer', minimum: 0, description: 'Code-point offset; use nextOffset from the preceding page.' },
        limit: { type: 'integer', minimum: 1, description: `Maximum ${config.recallPageChars} characters per page.` },
      },
      required: ['id'],
      additionalProperties: false,
    },
    resultSchema: {
      type: 'object',
      properties: {
        id: TEXT_SCHEMA,
        text: TEXT_SCHEMA,
        offset: { type: 'integer' },
        totalChars: { type: 'integer' },
        nextOffset: { type: 'integer', description: 'Next page offset; -1 means the output is complete.' },
      },
      required: ['id', 'text', 'offset', 'totalChars', 'nextOffset'],
      additionalProperties: false,
    },
    execute: async (args, exec) => {
      if (typeof args.id !== 'string') throw new TypeError('rtk_recall: id is required')
      const entry = originals.get(args.id)
      if (!entry || entry.owner !== ownerOf(exec)) {
        throw new Error('Original output is unavailable in this agent session. The plugin may have reloaded or the id may belong to another agent.')
      }
      const points = codePoints(entry.text)
      const offset = Number.isSafeInteger(args.offset) && args.offset >= 0 ? Math.min(args.offset, points.length) : 0
      const requestedLimit = Number.isSafeInteger(args.limit) && args.limit > 0 ? args.limit : config.recallPageChars
      const end = Math.min(points.length, offset + Math.min(requestedLimit, config.recallPageChars))
      return {
        id: args.id,
        text: points.slice(offset, end).join(''),
        offset,
        totalChars: points.length,
        nextOffset: end < points.length ? end : -1,
      }
    },
  })
}
